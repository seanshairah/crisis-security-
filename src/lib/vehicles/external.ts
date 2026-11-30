import { db } from "@/lib/db";
import { DomainError } from "@/lib/security/api-errors";
import { visitDerived, type Fuel } from "./rules";

/**
 * Read model for the external system. It exists so the receiver can reconcile after an outage:
 * everything a webhook carried can be fetched again, scoped to the sites its connection may use.
 * It never exposes guard, session or device identifiers.
 */
function shape(v: Awaited<ReturnType<typeof load>>[number]) {
  const a = v.events.find((e) => e.kind === "ARRIVAL");
  const d = v.events.find((e) => e.kind === "DEPARTURE");
  return {
    reference: v.reference,
    status: v.status,
    site: { id: v.location.id, name: v.location.name },
    truckRegistration: v.truckRegistration,
    trailerRegistration: v.trailerRegistration,
    vehicleType: v.vehicleType,
    driver: { name: v.driverName, idNumber: v.driverIdNumber },
    transportCompany: v.transportCompany,
    purpose: v.purpose,
    destination: v.destination,
    previousVisitReference: v.previous?.reference ?? null,
    arrivedAt: v.arrivedAt,
    departedAt: v.departedAt,
    arrival: a ? { fuel: a.fuel, odometerKm: a.odometerKm, note: a.note, flags: a.flags } : null,
    departure: d
      ? {
          fuel: d.fuel,
          odometerKm: d.odometerKm,
          driverConfirmed: d.driverConfirmed,
          cargoReference: d.cargoReference,
          destination: d.destination,
          note: d.note,
          flags: d.flags,
        }
      : null,
    derived: visitDerived({
      arrivedAt: v.arrivedAt,
      departedAt: v.departedAt,
      arrivalOdometerKm: a?.odometerKm ?? null,
      departureOdometerKm: d?.odometerKm ?? null,
      arrivalFuel: (a?.fuel as Fuel) ?? null,
      departureFuel: (d?.fuel as Fuel) ?? null,
    }),
    updatedAt: v.updatedAt,
  };
}

async function load(where: object, take: number, cursor?: string) {
  const rows = await db.vehicleVisit.findMany({
    where,
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: {
      events: { orderBy: { occurredAt: "asc" } },
      location: { select: { id: true, name: true } },
    },
  });
  const prevIds = rows.map((r) => r.previousVisitId).filter((x): x is string => !!x);
  const prevs = prevIds.length
    ? await db.vehicleVisit.findMany({
        where: { id: { in: prevIds } },
        select: { id: true, reference: true },
      })
    : [];
  return rows.map((r) => ({
    ...r,
    previous: prevs.find((p) => p.id === r.previousVisitId) ?? null,
  }));
}

export async function externalVisits(
  sites: string[],
  q: { updatedAfter?: string; cursor?: string; limit?: number; status?: string },
) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
  let after: Date | undefined;
  if (q.updatedAfter) {
    after = new Date(q.updatedAfter);
    if (Number.isNaN(after.getTime()))
      throw new DomainError("updatedAfter must be an ISO 8601 time");
  }
  if (q.status && !["INSIDE", "DEPARTED"].includes(q.status))
    throw new DomainError("status must be INSIDE or DEPARTED");
  const rows = await load(
    {
      locationId: { in: sites },
      ...(after ? { updatedAt: { gt: after } } : {}),
      ...(q.status ? { status: q.status } : {}),
    },
    limit + 1,
    q.cursor,
  );
  const page = rows.slice(0, limit);
  return { items: page.map(shape), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
}

export async function externalVisit(sites: string[], reference: string) {
  const [v] = await load({ reference, locationId: { in: sites } }, 1);
  if (!v) throw new DomainError("Reference not found", 404);
  return shape(v);
}
