import { db } from "@/lib/db";
import { inboundStatus, outboundConfig } from "./config";

/** Everything the admin screen needs about the inventory connection. Contains no secrets. */
export async function integrationStatus() {
  const out = outboundConfig();
  const inn = inboundStatus();
  const [groups, dead, lastOk, lastFail, oldest, evGroups, evDead, evLastOk, evOldest] =
    await Promise.all([
      db.gateDelivery.groupBy({ by: ["status"], _count: true }),
      db.gateDelivery.count({ where: { deadAt: { not: null } } }),
      db.gateDelivery.findFirst({
        where: { status: "SENT" },
        orderBy: { sentAt: "desc" },
        select: { sentAt: true },
      }),
      db.gateDeliveryAttempt.findFirst({
        where: { success: false },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true, detail: true, httpStatus: true },
      }),
      db.gateDelivery.findFirst({
        where: { status: { in: ["PENDING", "FAILED", "SENDING"] }, deadAt: null },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
      db.integrationEvent.groupBy({ by: ["status"], _count: true }),
      db.integrationEvent.count({ where: { deadAt: { not: null } } }),
      db.integrationEvent.findFirst({
        where: { status: "SENT" },
        orderBy: { sentAt: "desc" },
        select: { sentAt: true },
      }),
      db.integrationEvent.findFirst({
        where: { status: { in: ["PENDING", "FAILED", "SENDING"] }, deadAt: null },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      }),
    ]);
  const count = (s: string) =>
    (groups.find((g) => g.status === s)?._count ?? 0) +
    (evGroups.find((g) => g.status === s)?._count ?? 0);
  return {
    outbound: {
      configured: out.ok,
      problems: out.ok ? [] : out.problems,
      host: out.ok ? new URL(out.url).host : null,
    },
    inbound: inn,
    counts: {
      pending: count("PENDING") + count("SENDING"),
      failed: count("FAILED") - dead - evDead,
      sent: count("SENT"),
      needsAttention: dead + evDead,
    },
    lastDeliveredAt:
      [lastOk?.sentAt, evLastOk?.sentAt]
        .filter((d): d is Date => !!d)
        .sort((x, y) => y.getTime() - x.getTime())[0] ?? null,
    lastFailure: lastFail,
    oldestWaitingAt:
      [oldest?.createdAt, evOldest?.createdAt]
        .filter((d): d is Date => !!d)
        .sort((x, y) => x.getTime() - y.getTime())[0] ?? null,
  };
}
