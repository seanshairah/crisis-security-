import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { maxAttempts, outboundConfig } from "@/lib/gate/config";
import { backoffSeconds, postSigned } from "@/lib/gate/delivery";

/**
 * Durable outbound events for everything that is not a gate decision (vehicle movements, incidents).
 *
 * The event row is written in the same transaction as the record it describes, so it exists if and
 * only if the record does. Delivery happens later, from a worker, with retries; a receiver that is
 * down never blocks a guard. Events for one record are sent strictly in order.
 */
export type EventType =
  | "vehicle.arrived"
  | "vehicle.departed"
  | "vehicle.returned"
  | "vehicle.updated"
  | "security.incident_recorded";

export async function enqueueEvent(
  tx: Prisma.TransactionClient,
  e: { type: EventType; aggregateType: string; aggregateId: string; payload: object },
) {
  const last = await tx.integrationEvent.findFirst({
    where: { aggregateType: e.aggregateType, aggregateId: e.aggregateId },
    orderBy: { sequence: "desc" },
    select: { sequence: true },
  });
  const sequence = (last?.sequence ?? 0) + 1;
  return tx.integrationEvent.create({
    data: {
      type: e.type,
      aggregateType: e.aggregateType,
      aggregateId: e.aggregateId,
      sequence,
      payload: JSON.parse(
        JSON.stringify({ ...e.payload, event: e.type, schemaVersion: 1, sequence }),
      ),
    },
  });
}

async function waitingOnEarlier(aggregateType: string, aggregateId: string, sequence: number) {
  return (
    (await db.integrationEvent.count({
      where: { aggregateType, aggregateId, sequence: { lt: sequence }, status: { not: "SENT" } },
    })) > 0
  );
}

export async function deliverIntegrationEvents(limit = 10) {
  const cfg = outboundConfig();
  if (!cfg.ok) return { checked: 0, sent: 0, configured: false as const };
  const now = new Date();
  const due = await db.integrationEvent.findMany({
    where: {
      deadAt: null,
      OR: [
        { status: { in: ["PENDING", "FAILED"] }, nextAttemptAt: { lte: now } },
        { status: "SENDING", leaseUntil: { lt: now } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit * 3,
  });
  let sent = 0,
    handled = 0;
  for (const d of due) {
    if (handled >= limit) break;
    if (await waitingOnEarlier(d.aggregateType, d.aggregateId, d.sequence)) continue;
    const leaseUntil = new Date(Date.now() + 60_000);
    const claim = await db.integrationEvent.updateMany({
      where: { id: d.id, status: d.status, leaseUntil: d.leaseUntil },
      data: { status: "SENDING", leaseUntil, attempts: { increment: 1 } },
    });
    if (!claim.count) continue;
    handled++;
    const attempts = d.attempts + 1;
    const started = Date.now();
    const out = await postSigned(cfg.url, cfg.token, cfg.secret, d.type, d.id, {
      eventId: d.id,
      ...(d.payload as object),
    });
    const dead = !out.success && (out.permanent || attempts >= maxAttempts());
    const marked = await db.$transaction(async (tx) => {
      const r = await tx.integrationEvent.updateMany({
        where: { id: d.id, status: "SENDING", leaseUntil },
        data: {
          status: out.success ? "SENT" : "FAILED",
          leaseUntil: null,
          lastError: out.success ? null : out.detail,
          sentAt: out.success ? new Date() : null,
          deadAt: dead ? new Date() : null,
          nextAttemptAt: new Date(Date.now() + backoffSeconds(attempts) * 1000),
        },
      });
      if (r.count)
        await tx.integrationAttempt.create({
          data: {
            eventId: d.id,
            success: out.success,
            detail: out.detail,
            httpStatus: out.status ?? null,
            durationMs: Date.now() - started,
          },
        });
      return r.count > 0;
    });
    if (out.success && marked) sent++;
    if (dead && marked)
      await notify({
        type: "STATUS_UPDATE",
        severity: "CRITICAL",
        title: "Integration event needs attention",
        body: "An audit event could not be delivered to the external system and automatic retries have stopped. Open Integrations to retry.",
        url: "/integrations",
      }).catch(() => undefined);
  }
  return { checked: due.length, sent, configured: true as const };
}

/** An operator's retry: resets the count so it gets a full set of attempts again. */
export async function retryIntegrationEvent(id: string) {
  const r = await db.integrationEvent.updateMany({
    where: { id, status: { not: "SENT" } },
    data: {
      status: "PENDING",
      nextAttemptAt: new Date(),
      deadAt: null,
      attempts: 0,
      leaseUntil: null,
    },
  });
  return r.count > 0;
}
