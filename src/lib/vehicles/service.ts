import { randomInt } from "node:crypto";
import { Prisma, type VehicleEvent, type VehicleVisit } from "@prisma/client";
import { db } from "@/lib/db";
import { DomainError } from "@/lib/security/api-errors";
import type { SessionUser } from "@/lib/auth/session";
import { deviceSession, portalSite } from "@/lib/gate/service";
import { enqueueEvent, type EventType } from "@/lib/integration/outbox";
import {
  arrivalFlags,
  departureFlags,
  isMissingDeparture,
  truckKey,
  vehicleCommandSchema,
  visitDerived,
  type Fuel,
} from "./rules";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newReference = (at: Date) =>
  `VM-${at.toISOString().slice(0, 10).replace(/-/g, "")}-${Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

type Tx = Prisma.TransactionClient;
type VisitWithEvents = VehicleVisit & { events: VehicleEvent[] };

const arrivalOf = (v: VisitWithEvents) => v.events.find((e) => e.kind === "ARRIVAL") ?? null;
const departureOf = (v: VisitWithEvents) => v.events.find((e) => e.kind === "DEPARTURE") ?? null;

/** The frozen description of one event, in the shape the external system receives. */
async function payloadFor(
  tx: Tx,
  visit: VisitWithEvents,
  event: VehicleEvent,
  previousReference: string | null,
) {
  const [site, guard] = await Promise.all([
    tx.location.findUniqueOrThrow({
      where: { id: visit.locationId },
      select: { id: true, name: true },
    }),
    visit.guardId
      ? tx.guard.findUnique({
          where: { id: visit.guardId },
          select: { guardNo: true, firstName: true, lastName: true },
        })
      : null,
  ]);
  const a = arrivalOf(visit);
  const d = departureOf(visit);
  const derived = visitDerived({
    arrivedAt: visit.arrivedAt,
    departedAt: visit.departedAt,
    arrivalOdometerKm: a?.odometerKm ?? null,
    departureOdometerKm: d?.odometerKm ?? null,
    arrivalFuel: (a?.fuel as Fuel) ?? null,
    departureFuel: (d?.fuel as Fuel) ?? null,
  });
  const byUser = event.actor.startsWith("user:");
  return {
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    site,
    visit: {
      id: visit.id,
      reference: visit.reference,
      status: visit.status,
      truckRegistration: visit.truckRegistration,
      trailerRegistration: visit.trailerRegistration,
      vehicleType: visit.vehicleType,
      driver: { name: visit.driverName, idNumber: visit.driverIdNumber },
      transportCompany: visit.transportCompany,
      purpose: visit.purpose,
      destination: visit.destination,
      previousVisitReference: previousReference,
      arrivedAt: visit.arrivedAt,
      departedAt: visit.departedAt,
    },
    reading: { fuel: event.fuel, odometerKm: event.odometerKm },
    arrival: a ? { fuel: a.fuel, odometerKm: a.odometerKm, note: a.note } : null,
    departure: d
      ? {
          fuel: d.fuel,
          odometerKm: d.odometerKm,
          driverConfirmed: d.driverConfirmed,
          cargoReference: d.cargoReference,
          destination: d.destination,
          note: d.note,
        }
      : null,
    derived,
    flags: event.flags,
    note: event.note,
    recordedBy: byUser
      ? { kind: "USER" }
      : {
          kind: "GUARD",
          guardNo: guard?.guardNo ?? null,
          name: guard ? `${guard.firstName} ${guard.lastName}`.trim() : null,
        },
  };
}

async function reload(tx: Tx, id: string): Promise<VisitWithEvents> {
  return tx.vehicleVisit.findUniqueOrThrow({
    where: { id },
    include: { events: { orderBy: { occurredAt: "asc" } } },
  });
}

export type CommandResult = {
  visitId: string;
  reference: string;
  status: string;
  kind: string;
  flags: string[];
  replay: boolean;
};

/** The guard app's only write path. Safe to repeat: the same commandId returns the same outcome. */
export async function applyVehicleCommand(
  deviceId: string,
  input: unknown,
): Promise<CommandResult> {
  const d = vehicleCommandSchema.parse(input);
  const s = await deviceSession(deviceId, d.sessionId, d.capturedAt, true);
  const cp = await db.patrolCheckpoint.findFirst({
    where: { id: d.checkpointId, locationId: s.shift.locationId, active: true },
  });
  if (!cp) throw new DomainError("Choose an active gate at your assigned site", 403);
  const actor = `guard:${s.shift.guardId}`;
  const captured = new Date(d.capturedAt);

  const run = () =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PatrolSession" WHERE id=${s.id} FOR UPDATE`;
      const prior = await tx.vehicleEvent.findUnique({
        where: { actor_commandId: { actor, commandId: d.commandId } },
        include: { visit: true },
      });
      const wantKind = d.action === "VEHICLE_ARRIVE" ? "ARRIVAL" : "DEPARTURE";
      if (prior) {
        if (prior.kind !== wantKind)
          throw new DomainError("Command reference already used with different details", 409);
        return {
          visitId: prior.visitId,
          reference: prior.visit.reference,
          status: prior.visit.status,
          kind: prior.kind,
          flags: prior.flags as string[],
          replay: true,
        };
      }
      const receivedAt = new Date();
      if (d.action === "VEHICLE_ARRIVE") {
        const key = truckKey(d.truckRegistration);
        const inside = await tx.vehicleVisit.findFirst({
          where: { locationId: s.shift.locationId, truckKey: key, status: "INSIDE" },
          select: { reference: true },
        });
        if (inside)
          throw new DomainError(
            `This truck is already recorded inside (${inside.reference}). Record its departure first.`,
            409,
          );
        const previous = await tx.vehicleVisit.findFirst({
          where: { locationId: s.shift.locationId, truckKey: key, status: "DEPARTED" },
          orderBy: { departedAt: "desc" },
          include: { events: true },
        });
        const prevDeparture = previous?.events.find((e) => e.kind === "DEPARTURE") ?? null;
        const flags = arrivalFlags({
          odometerKm: d.odometerKm,
          previousDepartureOdometerKm: prevDeparture?.odometerKm ?? null,
          capturedAt: captured.getTime(),
          receivedAt: receivedAt.getTime(),
        });
        const visit = await tx.vehicleVisit.create({
          data: {
            reference: newReference(captured),
            locationId: s.shift.locationId,
            truckRegistration: d.truckRegistration.trim().toUpperCase(),
            truckKey: key,
            trailerRegistration: d.trailerRegistration || null,
            vehicleType: d.vehicleType,
            driverName: d.driverName,
            driverIdNumber: d.driverIdNumber || null,
            transportCompany: d.transportCompany || null,
            purpose: d.purpose,
            destination: d.destination || null,
            previousVisitId: previous?.id ?? null,
            arrivedAt: captured,
            guardId: s.shift.guardId,
            sessionId: s.id,
            events: {
              create: {
                kind: "ARRIVAL",
                occurredAt: captured,
                capturedAt: captured,
                receivedAt,
                fuel: d.fuel,
                odometerKm: d.odometerKm,
                note: d.note || null,
                actor,
                commandId: d.commandId,
                flags,
              },
            },
          },
        });
        const full = await reload(tx, visit.id);
        const ev = full.events[0];
        await enqueueEvent(tx, {
          type: previous ? "vehicle.returned" : "vehicle.arrived",
          aggregateType: "VehicleVisit",
          aggregateId: visit.id,
          payload: await payloadFor(tx, full, ev, previous?.reference ?? null),
        });
        return {
          visitId: visit.id,
          reference: visit.reference,
          status: "INSIDE",
          kind: "ARRIVAL",
          flags,
          replay: false,
        };
      }

      // Departure
      await tx.$queryRaw`SELECT id FROM "VehicleVisit" WHERE id=${d.visitId} FOR UPDATE`;
      const visit = await tx.vehicleVisit.findFirst({
        where: { id: d.visitId, locationId: s.shift.locationId },
        include: { events: { orderBy: { occurredAt: "asc" } } },
      });
      if (!visit) throw new DomainError("Vehicle record not found at your site", 404);
      if (visit.status !== "INSIDE")
        throw new DomainError("This truck already has a departure recorded", 409);
      if (captured.getTime() < visit.arrivedAt.getTime())
        throw new DomainError("The departure time cannot be before the arrival time");
      const arrival = arrivalOf(visit);
      const flags = departureFlags({
        odometerKm: d.odometerKm,
        arrivalOdometerKm: arrival?.odometerKm ?? null,
        fuel: d.fuel,
        arrivalFuel: (arrival?.fuel as Fuel) ?? null,
        capturedAt: captured.getTime(),
        receivedAt: receivedAt.getTime(),
      });
      await tx.vehicleVisit.update({
        where: { id: visit.id },
        data: {
          status: "DEPARTED",
          departedAt: captured,
          events: {
            create: {
              kind: "DEPARTURE",
              occurredAt: captured,
              capturedAt: captured,
              receivedAt,
              fuel: d.fuel,
              odometerKm: d.odometerKm,
              driverConfirmed: d.driverConfirmed,
              cargoReference: d.cargoReference || null,
              destination: d.destination || null,
              note: d.note || null,
              actor,
              commandId: d.commandId,
              flags,
            },
          },
        },
      });
      const full = await reload(tx, visit.id);
      const ev = departureOf(full)!;
      const prev = visit.previousVisitId
        ? ((
            await tx.vehicleVisit.findUnique({
              where: { id: visit.previousVisitId },
              select: { reference: true },
            })
          )?.reference ?? null)
        : null;
      await enqueueEvent(tx, {
        type: "vehicle.departed",
        aggregateType: "VehicleVisit",
        aggregateId: visit.id,
        payload: await payloadFor(tx, full, ev, prev),
      });
      return {
        visitId: visit.id,
        reference: visit.reference,
        status: "DEPARTED",
        kind: "DEPARTURE",
        flags,
        replay: false,
      };
    });

  try {
    return await run();
  } catch (e) {
    // Two phones recording the same truck at once: the loser retries once and gets the clean 409 or replay.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return run();
    throw e;
  }
}

/** What the guard sees: trucks inside now, plus a search so a returning truck can be found and linked. */
export async function listForGuard(deviceId: string, sessionId: string, q = "") {
  const s = await deviceSession(deviceId, sessionId);
  q = q.trim().slice(0, 40);
  const key = truckKey(q);
  const select = {
    id: true,
    reference: true,
    truckRegistration: true,
    trailerRegistration: true,
    vehicleType: true,
    driverName: true,
    transportCompany: true,
    destination: true,
    status: true,
    arrivedAt: true,
    departedAt: true,
    events: {
      select: { kind: true, fuel: true, odometerKm: true },
      orderBy: { occurredAt: "asc" as const },
    },
  };
  const [inside, matches, site, checkpoints] = await Promise.all([
    db.vehicleVisit.findMany({
      where: { locationId: s.shift.locationId, status: "INSIDE" },
      orderBy: { arrivedAt: "desc" },
      take: 100,
      select,
    }),
    key
      ? db.vehicleVisit.findMany({
          where: { locationId: s.shift.locationId, truckKey: { contains: key } },
          orderBy: { arrivedAt: "desc" },
          take: 20,
          select,
        })
      : [],
    db.location.findUniqueOrThrow({ where: { id: s.shift.locationId }, select: { name: true } }),
    db.patrolCheckpoint.findMany({
      where: { locationId: s.shift.locationId, active: true },
      select: { id: true, name: true },
    }),
  ]);
  return { siteName: site.name, inside, matches, checkpoints };
}

/** Supervisors can correct descriptive fields and add notes. The readings and the original event are never edited. */
export async function annotateVisit(
  user: SessionUser,
  id: string,
  input: { note: string; driverName?: string; transportCompany?: string; destination?: string },
) {
  const note = input.note.trim();
  if (!note) throw new DomainError("Explain the correction or add a note");
  const v = await db.vehicleVisit.findUnique({ where: { id } });
  if (!v) throw new DomainError("Vehicle record not found", 404);
  await portalSite(user, v.locationId);
  const changes: string[] = [];
  const data: Prisma.VehicleVisitUpdateInput = {};
  const set = (k: "driverName" | "transportCompany" | "destination", label: string) => {
    const next = input[k]?.trim();
    if (next !== undefined && next !== "" && next !== (v[k] ?? "")) {
      changes.push(`${label}: ${v[k] ?? "(blank)"} → ${next}`);
      data[k] = next;
    }
  };
  set("driverName", "Driver");
  set("transportCompany", "Transport company");
  set("destination", "Destination");
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "VehicleVisit" WHERE id=${id} FOR UPDATE`;
    if (changes.length) await tx.vehicleVisit.update({ where: { id }, data });
    await tx.vehicleEvent.create({
      data: {
        visitId: id,
        kind: "UPDATE",
        occurredAt: new Date(),
        actor: `user:${user.id}`,
        note: [note, ...changes].join("\n"),
      },
    });
    const full = await reload(tx, id);
    const ev = full.events[full.events.length - 1];
    const prev = v.previousVisitId
      ? ((
          await tx.vehicleVisit.findUnique({
            where: { id: v.previousVisitId },
            select: { reference: true },
          })
        )?.reference ?? null)
      : null;
    await enqueueEvent(tx, {
      type: "vehicle.updated",
      aggregateType: "VehicleVisit",
      aggregateId: id,
      payload: await payloadFor(tx, full, ev, prev),
    });
    return full;
  });
}

export type DashboardFilters = {
  q?: string;
  status?: "INSIDE" | "DEPARTED" | "";
  locationId?: string;
  from?: Date;
  to?: Date;
  exceptionsOnly?: boolean;
};

/** Portal view. Supervisors only ever see the sites assigned to them; the filter is applied in the query. */
export async function vehicleDashboard(user: SessionUser, f: DashboardFilters) {
  const sites = await db.location.findMany({
    where: user.role === "SUPERVISOR" ? { supervisorId: user.id } : {},
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const siteIds = f.locationId
    ? sites.filter((s) => s.id === f.locationId).map((s) => s.id)
    : sites.map((s) => s.id);
  const q = f.q?.trim();
  const visits = await db.vehicleVisit.findMany({
    where: {
      locationId: { in: siteIds },
      ...(f.status ? { status: f.status } : {}),
      ...(f.from || f.to
        ? { arrivedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } }
        : {}),
      ...(q
        ? {
            OR: [
              { truckKey: { contains: truckKey(q) || "~~" } },
              { reference: { contains: q.toUpperCase() } },
              { driverName: { contains: q, mode: "insensitive" } },
              { transportCompany: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: { events: { orderBy: { occurredAt: "asc" } }, location: { select: { name: true } } },
    orderBy: { arrivedAt: "desc" },
    take: 200,
  });
  const rows = visits.map((v) => {
    const a = arrivalOf(v);
    const d = departureOf(v);
    const flags = new Set<string>();
    for (const e of v.events) for (const fl of e.flags as string[]) flags.add(fl);
    if (isMissingDeparture(v.status, v.arrivedAt)) flags.add("MISSING_DEPARTURE");
    return {
      id: v.id,
      reference: v.reference,
      site: v.location.name,
      locationId: v.locationId,
      truckRegistration: v.truckRegistration,
      trailerRegistration: v.trailerRegistration,
      driverName: v.driverName,
      transportCompany: v.transportCompany,
      purpose: v.purpose,
      destination: v.destination,
      status: v.status,
      isReturn: !!v.previousVisitId,
      arrivedAt: v.arrivedAt,
      departedAt: v.departedAt,
      arrival: a ? { fuel: a.fuel, odometerKm: a.odometerKm } : null,
      departure: d ? { fuel: d.fuel, odometerKm: d.odometerKm } : null,
      derived: visitDerived({
        arrivedAt: v.arrivedAt,
        departedAt: v.departedAt,
        arrivalOdometerKm: a?.odometerKm ?? null,
        departureOdometerKm: d?.odometerKm ?? null,
        arrivalFuel: (a?.fuel as Fuel) ?? null,
        departureFuel: (d?.fuel as Fuel) ?? null,
      }),
      flags: [...flags],
    };
  });
  const filtered = f.exceptionsOnly ? rows.filter((r) => r.flags.length) : rows;
  return {
    sites,
    rows: filtered,
    counts: {
      inside: filtered.filter((r) => r.status === "INSIDE").length,
      departed: filtered.filter((r) => r.status === "DEPARTED").length,
      returns: filtered.filter((r) => r.isReturn).length,
      exceptions: filtered.filter((r) => r.flags.length).length,
    },
  };
}

export async function visitDetail(user: SessionUser, reference: string) {
  const v = await db.vehicleVisit.findUnique({
    where: { reference },
    include: { events: { orderBy: { occurredAt: "asc" } }, location: { select: { name: true } } },
  });
  if (!v) throw new DomainError("Vehicle record not found", 404);
  await portalSite(user, v.locationId);
  const [previous, next, guards, events] = await Promise.all([
    v.previousVisitId
      ? db.vehicleVisit.findUnique({
          where: { id: v.previousVisitId },
          select: { reference: true },
        })
      : null,
    db.vehicleVisit.findFirst({ where: { previousVisitId: v.id }, select: { reference: true } }),
    db.guard.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              v.events
                .map((e) => e.actor)
                .filter((a) => a.startsWith("guard:"))
                .map((a) => a.slice(6)),
            ),
          ],
        },
      },
      select: { id: true, firstName: true, lastName: true, guardNo: true },
    }),
    db.integrationEvent.findMany({
      where: { aggregateType: "VehicleVisit", aggregateId: v.id },
      orderBy: { sequence: "asc" },
      select: {
        id: true,
        type: true,
        sequence: true,
        status: true,
        attempts: true,
        sentAt: true,
        deadAt: true,
        lastError: true,
      },
    }),
  ]);
  return {
    visit: v,
    previous: previous?.reference ?? null,
    next: next?.reference ?? null,
    guards,
    deliveries: events,
  };
}

export const eventTypeFor = (previous: boolean): EventType =>
  previous ? "vehicle.returned" : "vehicle.arrived";
