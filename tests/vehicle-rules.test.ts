import test from "node:test";
import assert from "node:assert/strict";
import {
  arrivalFlags,
  departureFlags,
  isMissingDeparture,
  truckKey,
  vehicleCommandSchema,
  visitDerived,
} from "../src/lib/vehicles/rules";

const t = Date.parse("2026-11-30T08:00:00Z");

test("plates match regardless of case, spaces and punctuation", () => {
  assert.equal(truckKey("afn 4821"), "AFN4821");
  assert.equal(truckKey("AFN-4821"), truckKey(" afn4821 "));
});

test("a departure odometer below arrival is flagged, equal or higher is not", () => {
  const base = {
    arrivalOdometerKm: 1000,
    fuel: "HALF" as const,
    arrivalFuel: "HALF" as const,
    capturedAt: t,
    receivedAt: t,
  };
  assert.deepEqual(departureFlags({ ...base, odometerKm: 990 }), ["ODOMETER_DECREASED"]);
  assert.deepEqual(departureFlags({ ...base, odometerKm: 1000 }), []);
  assert.deepEqual(departureFlags({ ...base, odometerKm: 1012 }), []);
});

test("more fuel leaving than arriving is flagged; less is normal", () => {
  const base = { odometerKm: 1, arrivalOdometerKm: 1, capturedAt: t, receivedAt: t };
  assert.ok(
    departureFlags({ ...base, fuel: "FULL", arrivalFuel: "HALF" }).includes(
      "FUEL_INCREASED_ON_SITE",
    ),
  );
  assert.deepEqual(departureFlags({ ...base, fuel: "QUARTER", arrivalFuel: "HALF" }), []);
});

test("a return reading below the last departure is flagged", () => {
  assert.deepEqual(
    arrivalFlags({
      odometerKm: 5000,
      previousDepartureOdometerKm: 5100,
      capturedAt: t,
      receivedAt: t,
    }),
    ["ODOMETER_BELOW_LAST_DEPARTURE"],
  );
  assert.deepEqual(
    arrivalFlags({
      odometerKm: 5100,
      previousDepartureOdometerKm: null,
      capturedAt: t,
      receivedAt: t,
    }),
    [],
  );
});

test("records uploaded more than 15 minutes late are marked", () => {
  assert.ok(
    arrivalFlags({
      odometerKm: 1,
      previousDepartureOdometerKm: null,
      capturedAt: t,
      receivedAt: t + 16 * 60_000,
    }).includes("LATE_UPLOAD"),
  );
  assert.ok(
    !arrivalFlags({
      odometerKm: 1,
      previousDepartureOdometerKm: null,
      capturedAt: t,
      receivedAt: t + 14 * 60_000,
    }).includes("LATE_UPLOAD"),
  );
});

test("time on site, mileage and fuel change are derived from the two readings", () => {
  const d = visitDerived({
    arrivedAt: new Date(t),
    departedAt: new Date(t + 95 * 60_000),
    arrivalOdometerKm: 1000,
    departureOdometerKm: 1012,
    arrivalFuel: "FULL",
    departureFuel: "HALF",
  });
  assert.deepEqual(d, { minutesOnSite: 95, odometerDeltaKm: 12, fuelLevelChange: -2 });
  assert.deepEqual(
    visitDerived({
      arrivedAt: new Date(t),
      departedAt: null,
      arrivalOdometerKm: 1,
      departureOdometerKm: null,
      arrivalFuel: "FULL",
      departureFuel: null,
    }),
    { minutesOnSite: null, odometerDeltaKm: null, fuelLevelChange: null },
  );
});

test("a truck still inside after 24 hours has a missing departure", () => {
  assert.ok(isMissingDeparture("INSIDE", new Date(t), t + 25 * 3_600_000));
  assert.ok(!isMissingDeparture("INSIDE", new Date(t), t + 23 * 3_600_000));
  assert.ok(!isMissingDeparture("DEPARTED", new Date(t), t + 99 * 3_600_000));
});

test("the guard command is bounded and requires the readings", () => {
  const ok = {
    action: "VEHICLE_ARRIVE",
    commandId: crypto.randomUUID(),
    sessionId: "s1",
    checkpointId: "c1",
    capturedAt: "2026-11-30T08:00:00.000Z",
    truckRegistration: "AFN 4821",
    vehicleType: "TRUCK",
    driverName: "Tendai Moyo",
    purpose: "Deliver maize",
    fuel: "HALF",
    odometerKm: 120345,
  };
  assert.equal(vehicleCommandSchema.safeParse(ok).success, true);
  for (const bad of [
    { odometerKm: -1 },
    { odometerKm: 1.5 },
    { fuel: "LOTS" },
    { truckRegistration: "" },
    { driverName: "" },
  ])
    assert.equal(
      vehicleCommandSchema.safeParse({ ...ok, ...bad }).success,
      false,
      JSON.stringify(bad),
    );
});
