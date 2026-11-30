import { z } from "zod";

/** Fuel is a gauge reading, so it is a short ordered scale, not a number. */
export const FUEL = ["FULL", "THREE_QUARTER", "HALF", "QUARTER", "RESERVE"] as const;
export type Fuel = (typeof FUEL)[number];
export const FUEL_LEVEL: Record<Fuel, number> = {
  FULL: 4,
  THREE_QUARTER: 3,
  HALF: 2,
  QUARTER: 1,
  RESERVE: 0,
};
export const FUEL_LABEL: Record<Fuel, string> = {
  FULL: "Full",
  THREE_QUARTER: "3/4",
  HALF: "Half",
  QUARTER: "1/4",
  RESERVE: "Reserve / empty",
};
export const VEHICLE_TYPES = ["TRUCK", "TANKER", "VAN", "CAR", "TRACTOR", "OTHER"] as const;

/** Matching key for a plate: case, spaces and punctuation never make one truck look like two. */
export function truckKey(registration: string): string {
  return registration.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export type Flag =
  | "ODOMETER_DECREASED" // departure reading below the arrival reading
  | "ODOMETER_BELOW_LAST_DEPARTURE" // return reading below the last time it left
  | "FUEL_INCREASED_ON_SITE" // more fuel leaving than arriving
  | "LATE_UPLOAD"; // reached the server long after it happened

export const FLAG_LABEL: Record<Flag | "MISSING_DEPARTURE", string> = {
  ODOMETER_DECREASED: "Odometer lower on departure than arrival",
  ODOMETER_BELOW_LAST_DEPARTURE: "Odometer lower than when it last left",
  FUEL_INCREASED_ON_SITE: "Fuel level higher leaving than arriving",
  LATE_UPLOAD: "Recorded offline and uploaded late",
  MISSING_DEPARTURE: "No departure recorded",
};

export const LATE_UPLOAD_MS = 15 * 60_000;
export const MISSING_DEPARTURE_MS = 24 * 3_600_000;

export function arrivalFlags(input: {
  odometerKm: number;
  previousDepartureOdometerKm: number | null;
  capturedAt: number;
  receivedAt: number;
}): Flag[] {
  const flags: Flag[] = [];
  if (
    input.previousDepartureOdometerKm !== null &&
    input.odometerKm < input.previousDepartureOdometerKm
  )
    flags.push("ODOMETER_BELOW_LAST_DEPARTURE");
  if (input.receivedAt - input.capturedAt > LATE_UPLOAD_MS) flags.push("LATE_UPLOAD");
  return flags;
}

export function departureFlags(input: {
  odometerKm: number;
  arrivalOdometerKm: number | null;
  fuel: Fuel;
  arrivalFuel: Fuel | null;
  capturedAt: number;
  receivedAt: number;
}): Flag[] {
  const flags: Flag[] = [];
  if (input.arrivalOdometerKm !== null && input.odometerKm < input.arrivalOdometerKm)
    flags.push("ODOMETER_DECREASED");
  if (input.arrivalFuel && FUEL_LEVEL[input.fuel] > FUEL_LEVEL[input.arrivalFuel])
    flags.push("FUEL_INCREASED_ON_SITE");
  if (input.receivedAt - input.capturedAt > LATE_UPLOAD_MS) flags.push("LATE_UPLOAD");
  return flags;
}

/** What changed between arrival and departure. Odometer difference is only meaningful when it is not negative. */
export function visitDerived(a: {
  arrivedAt: Date;
  departedAt: Date | null;
  arrivalOdometerKm: number | null;
  departureOdometerKm: number | null;
  arrivalFuel: Fuel | null;
  departureFuel: Fuel | null;
}) {
  const minutesOnSite = a.departedAt
    ? Math.max(0, Math.round((a.departedAt.getTime() - a.arrivedAt.getTime()) / 60_000))
    : null;
  const odometerDeltaKm =
    a.arrivalOdometerKm !== null && a.departureOdometerKm !== null
      ? a.departureOdometerKm - a.arrivalOdometerKm
      : null;
  const fuelLevelChange =
    a.arrivalFuel && a.departureFuel
      ? FUEL_LEVEL[a.departureFuel] - FUEL_LEVEL[a.arrivalFuel]
      : null;
  return { minutesOnSite, odometerDeltaKm, fuelLevelChange };
}

export function isMissingDeparture(status: string, arrivedAt: Date, now = Date.now()) {
  return status === "INSIDE" && now - arrivedAt.getTime() > MISSING_DEPARTURE_MS;
}

const text = (max: number) => z.string().trim().max(max);
const base = {
  commandId: z.uuid(),
  sessionId: z.string().min(1).max(100),
  checkpointId: z.string().min(1).max(100),
  capturedAt: z.iso.datetime(),
};

/** Commands the guard app queues. Everything a guard types is bounded and checked here, not on the phone. */
export const vehicleCommandSchema = z.discriminatedUnion("action", [
  z.object({
    ...base,
    action: z.literal("VEHICLE_ARRIVE"),
    truckRegistration: text(20).min(2),
    trailerRegistration: text(20).default(""),
    vehicleType: z.enum(VEHICLE_TYPES),
    driverName: text(120).min(2),
    driverIdNumber: text(40).default(""),
    transportCompany: text(120).default(""),
    purpose: text(200).min(2),
    destination: text(120).default(""),
    fuel: z.enum(FUEL),
    odometerKm: z.number().int().min(0).max(9_999_999),
    note: text(1000).default(""),
  }),
  z.object({
    ...base,
    action: z.literal("VEHICLE_DEPART"),
    visitId: z.string().min(1).max(100),
    fuel: z.enum(FUEL),
    odometerKm: z.number().int().min(0).max(9_999_999),
    driverConfirmed: z.boolean(),
    cargoReference: text(60).default(""),
    destination: text(120).default(""),
    note: text(1000).default(""),
  }),
]);
export type VehicleCommand = z.infer<typeof vehicleCommandSchema>;
