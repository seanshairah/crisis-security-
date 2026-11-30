import { db } from "@/lib/db";
import type { IncidentCategory, IncidentSource, Severity } from "@prisma/client";
import { audit } from "@/lib/audit";
import { enqueueEvent } from "@/lib/integration/outbox";

export type CreateIncidentInput = {
  guardId: string;
  locationId: string;
  shiftId?: string | null;
  category: IncidentCategory;
  severity: Severity;
  description: string;
  source: IncidentSource;
  supervisorId?: string | null;
  occurredAt?: Date;
  actorUserId?: string | null;
  actorName?: string;
};

export async function nextIncidentNo(): Promise<string> {
  const year = new Date().getFullYear();
  const count = await db.incident.count({ where: { incidentNo: { startsWith: `INC-${year}-` } } });
  return `INC-${year}-${String(count + 1).padStart(4, "0")}`;
}

export async function createIncident(input: CreateIncidentInput) {
  const incidentNo = await nextIncidentNo();
  // The outbound audit event is written in the same transaction, so an incident exists if and only if
  // its event is queued. Delivery happens later and never blocks recording.
  const incident = await db.$transaction(async (tx) => {
    const created = await tx.incident.create({
      data: {
        incidentNo,
        guardId: input.guardId,
        locationId: input.locationId,
        shiftId: input.shiftId ?? null,
        category: input.category,
        severity: input.severity,
        description: input.description,
        source: input.source,
        supervisorId: input.supervisorId ?? null,
        occurredAt: input.occurredAt ?? new Date(),
      },
    });
    const [site, guard] = await Promise.all([
      tx.location.findUnique({ where: { id: input.locationId }, select: { id: true, name: true } }),
      tx.guard.findUnique({
        where: { id: input.guardId },
        select: { guardNo: true, firstName: true, lastName: true },
      }),
    ]);
    await enqueueEvent(tx, {
      type: "security.incident_recorded",
      aggregateType: "Incident",
      aggregateId: created.id,
      payload: {
        occurredAt: created.occurredAt,
        site,
        incident: {
          id: created.id,
          number: created.incidentNo,
          category: created.category,
          severity: created.severity,
          status: created.status,
          source: created.source,
          description: created.description,
        },
        recordedBy: {
          kind: "GUARD",
          guardNo: guard?.guardNo ?? null,
          name: guard ? `${guard.firstName} ${guard.lastName}`.trim() : null,
        },
      },
    });
    return created;
  });
  await audit({
    userId: input.actorUserId,
    actor: input.actorName ?? "system",
    action: "INCIDENT_CREATED",
    entity: "Incident",
    entityId: incident.id,
    details: { incidentNo, category: input.category, severity: input.severity },
  });
  // A site that asks for it gets a draft client message for the super admin to approve. Nothing is sent from here.
  if (input.category === "EMERGENCY" || input.severity === "CRITICAL") {
    const { onEmergencyReported } = await import("@/lib/client-notifications/rules");
    await onEmergencyReported(incident.id).catch(() => undefined);
  }
  return incident;
}

export const CATEGORY_LABEL: Record<IncidentCategory, string> = {
  THEFT: "Theft",
  UNAUTHORIZED_ACCESS: "Unauthorised access",
  MEDICAL_EMERGENCY: "Medical emergency",
  FIRE: "Fire",
  VIOLENCE: "Violence",
  EQUIPMENT_PROBLEM: "Equipment problem",
  SUSPICIOUS_ACTIVITY: "Suspicious activity",
  ASSISTANCE_REQUEST: "Assistance request",
  EMERGENCY: "Emergency",
  OTHER: "Other",
};

export const sevTone = (s: string) =>
  (s === "CRITICAL" || s === "HIGH" ? "critical" : s === "MEDIUM" ? "warn" : "neutral") as
    "critical" | "warn" | "neutral";
export const statusTone = (s: string) =>
  (s === "OPEN" ? "critical" : s === "ACKNOWLEDGED" ? "warn" : "ok") as "critical" | "warn" | "ok";
