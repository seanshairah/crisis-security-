/** Only runs against its dedicated disposable local database. Never loads .env.local. */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { db } from "../../src/lib/db";
import {
  applyVehicleCommand,
  annotateVisit,
  listForGuard,
  vehicleDashboard,
  visitDetail,
} from "../../src/lib/vehicles/service";
import { deliverIntegrationEvents, retryIntegrationEvent } from "../../src/lib/integration/outbox";
import {
  signGateBody,
  verifyGateSignature,
  verifyGateSignatureAny,
} from "../../src/lib/gate/signing";
import { createIncident } from "../../src/lib/services/incidents";
import { GET as listRoute } from "../../src/app/api/integration/v1/vehicle-visits/route";
import { GET as oneRoute } from "../../src/app/api/integration/v1/vehicle-visits/[reference]/route";

const url = new URL(process.env.DATABASE_URL ?? "http://missing");
if (
  url.hostname !== "127.0.0.1" ||
  url.port !== "55440" ||
  !["crisis_gate_fresh", "crisis_gate_upgrade"].includes(url.pathname.slice(1))
)
  throw Error("Use the disposable gate test databases on 127.0.0.1:55440");
const suffix = randomUUID();
let checks = 0;
const ok = (m: string) => {
  checks++;
  void m;
};

async function main() {
  const client = await db.client.create({ data: { code: suffix, name: "Vehicle fixture" } });
  const owner = await db.user.create({
    data: {
      name: "Warehouse supervisor",
      email: `${suffix}@example.invalid`,
      passwordHash: "not-a-login",
      role: "SUPERVISOR",
    },
  });
  const site = await db.location.create({
    data: {
      code: suffix,
      name: "Fixture warehouse",
      address: "Test only",
      clientId: client.id,
      supervisorId: owner.id,
    },
  });
  const other = await db.location.create({
    data: {
      code: suffix + "-o",
      name: "Other warehouse",
      address: "Test only",
      clientId: client.id,
    },
  });
  const guard = await db.guard.create({
    data: {
      guardNo: suffix,
      firstName: "Fixture",
      lastName: "Guard",
      phone: suffix,
      nationalId: suffix,
    },
  });
  const guard2 = await db.guard.create({
    data: {
      guardNo: suffix + "2",
      firstName: "Other",
      lastName: "Guard",
      phone: suffix + "2",
      nationalId: suffix + "2",
    },
  });
  const mkShift = (g: string, l: string) =>
    db.shift.create({
      data: {
        guardId: g,
        locationId: l,
        startAt: new Date(Date.now() - 3600000),
        endAt: new Date(Date.now() + 3600000),
        durationMinutes: 120,
      },
    });
  const mkDevice = (n: string) =>
    db.gatewayDevice.create({
      data: {
        deviceName: n,
        phoneNumber: suffix + n,
        activationStatus: "ACTIVE",
        tokenHash: createHash("sha256").update(randomUUID()).digest("hex"),
        mode: "GUARD",
      },
    });
  const shift = await mkShift(guard.id, site.id);
  const shift2 = await mkShift(guard2.id, other.id);
  const device = await mkDevice("a");
  const device2 = await mkDevice("b");
  const mkSession = (d: string, s: { id: string; startAt: Date; endAt: Date }) =>
    db.patrolSession.create({
      data: {
        deviceId: d,
        shiftId: s.id,
        startedAt: s.startAt,
        expiresAt: s.endAt,
        policyVersion: 1,
      },
    });
  const session = await mkSession(device.id, shift);
  const session2 = await mkSession(device2.id, shift2);
  const gate = await db.patrolCheckpoint.create({
    data: {
      locationId: site.id,
      name: "Weighbridge",
      qrHash: suffix,
      latitude: -17,
      longitude: 31,
    },
  });
  const gate2 = await db.patrolCheckpoint.create({
    data: {
      locationId: other.id,
      name: "Other gate",
      qrHash: suffix + "o",
      latitude: -17,
      longitude: 31,
    },
  });
  const user = {
    id: owner.id,
    name: owner.name,
    email: owner.email,
    role: owner.role,
    avatarUrl: null,
    title: null,
  };

  const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
  const arrive = (over: Record<string, unknown> = {}) => ({
    action: "VEHICLE_ARRIVE",
    commandId: randomUUID(),
    sessionId: session.id,
    checkpointId: gate.id,
    capturedAt: iso(120_000),
    truckRegistration: "AFN 4821",
    trailerRegistration: "TR 77",
    vehicleType: "TRUCK",
    driverName: "Tendai Moyo",
    driverIdNumber: "63-123456X63",
    transportCompany: "Tafara Haulage",
    purpose: "Deliver maize",
    destination: "Warehouse 2",
    fuel: "HALF",
    odometerKm: 120_000,
    note: "",
    ...over,
  });
  const depart = (visitId: string, over: Record<string, unknown> = {}) => ({
    action: "VEHICLE_DEPART",
    commandId: randomUUID(),
    sessionId: session.id,
    checkpointId: gate.id,
    capturedAt: iso(60_000),
    visitId,
    fuel: "QUARTER",
    odometerKm: 120_012,
    driverConfirmed: true,
    cargoReference: "DN-20418",
    destination: "Harare",
    note: "",
    ...over,
  });

  // 1. Arrival, and a parallel replay of the very same command is one record.
  const a1 = arrive();
  const [r1, r1b] = await Promise.all([
    applyVehicleCommand(device.id, a1),
    applyVehicleCommand(device.id, a1),
  ]);
  assert.equal(r1.visitId, r1b.visitId);
  assert.match(r1.reference, /^VM-\d{8}-[A-Z0-9]{5}$/);
  assert.equal(await db.vehicleVisit.count({ where: { locationId: site.id } }), 1);
  assert.equal(await db.vehicleEvent.count({ where: { visitId: r1.visitId } }), 1);
  assert.equal(await db.integrationEvent.count({ where: { aggregateId: r1.visitId } }), 1);
  ok("arrival + replay");
  const ev1 = await db.integrationEvent.findFirstOrThrow({ where: { aggregateId: r1.visitId } });
  assert.equal(ev1.type, "vehicle.arrived");
  const p1 = JSON.stringify(ev1.payload);
  for (const leak of [guard.id, session.id, device.id, "sessionId", "deviceId", "checkpointId"])
    assert.ok(!p1.includes(leak), `payload must not contain ${leak}`);
  assert.equal(
    (ev1.payload as { visit: { truckRegistration: string } }).visit.truckRegistration,
    "AFN 4821",
  );
  ok("payload shape and privacy");
  // A reused commandId with a different kind is refused.
  await assert.rejects(
    () => applyVehicleCommand(device.id, depart(r1.visitId, { commandId: a1.commandId })),
    /already used/,
  );
  ok("commandId reuse");

  // 2. The same truck cannot arrive twice: any spelling of the plate matches.
  await assert.rejects(
    () => applyVehicleCommand(device.id, arrive({ truckRegistration: "afn-4821" })),
    /already recorded inside/,
  );
  ok("duplicate arrival refused");
  // Bad readings are rejected before anything is written.
  await assert.rejects(() =>
    applyVehicleCommand(device.id, arrive({ truckRegistration: "ZZZ 1", odometerKm: -5 })),
  );
  await assert.rejects(() =>
    applyVehicleCommand(device.id, arrive({ truckRegistration: "ZZZ 1", fuel: "LOTS" })),
  );
  assert.equal(await db.vehicleVisit.count({ where: { locationId: site.id } }), 1);
  ok("validation");

  // 3. Site isolation for the guard.
  await assert.rejects(
    () =>
      applyVehicleCommand(
        device2.id,
        depart(r1.visitId, { sessionId: session2.id, checkpointId: gate2.id }),
      ),
    /not found at your site/,
  );
  await assert.rejects(
    () =>
      applyVehicleCommand(
        device.id,
        arrive({ truckRegistration: "AAA 1", checkpointId: gate2.id }),
      ),
    /active gate at your assigned site/,
  );
  const guardView = await listForGuard(device.id, session.id, "afn4821");
  assert.equal(guardView.inside.length, 1);
  assert.equal((await listForGuard(device2.id, session2.id, "afn4821")).matches.length, 0);
  ok("guard site isolation");

  // 4. Departure with inconsistent readings is accepted but flagged, and the arrival is untouched.
  await assert.rejects(
    () => applyVehicleCommand(device.id, depart(r1.visitId, { capturedAt: iso(600_000) })),
    /before the arrival/,
  );
  const d1 = await applyVehicleCommand(
    device.id,
    depart(r1.visitId, { fuel: "FULL", odometerKm: 119_990 }),
  );
  assert.deepEqual([...d1.flags].sort(), ["FUEL_INCREASED_ON_SITE", "ODOMETER_DECREASED"]);
  const arrivalAfter = await db.vehicleEvent.findFirstOrThrow({
    where: { visitId: r1.visitId, kind: "ARRIVAL" },
  });
  assert.equal(arrivalAfter.odometerKm, 120_000);
  assert.equal(arrivalAfter.fuel, "HALF");
  await assert.rejects(
    () => applyVehicleCommand(device.id, depart(r1.visitId)),
    /already has a departure/,
  );
  const dep = await db.integrationEvent.findFirstOrThrow({
    where: { aggregateId: r1.visitId, sequence: 2 },
  });
  assert.equal(dep.type, "vehicle.departed");
  const dp = dep.payload as { derived: { odometerDeltaKm: number; fuelLevelChange: number } };
  assert.equal(dp.derived.odometerDeltaKm, -10);
  assert.equal(dp.derived.fuelLevelChange, 2);
  ok("departure flags + immutability");

  // 5. Return: linked to the previous visit; reading below the last departure is flagged.
  const rt = await applyVehicleCommand(
    device.id,
    arrive({ odometerKm: 119_000, capturedAt: iso(30_000) }),
  );
  const rtVisit = await db.vehicleVisit.findUniqueOrThrow({ where: { id: rt.visitId } });
  assert.equal(rtVisit.previousVisitId, r1.visitId);
  assert.ok(rt.flags.includes("ODOMETER_BELOW_LAST_DEPARTURE"));
  const rtEv = await db.integrationEvent.findFirstOrThrow({ where: { aggregateId: rt.visitId } });
  assert.equal(rtEv.type, "vehicle.returned");
  assert.equal(
    (rtEv.payload as { visit: { previousVisitReference: string } }).visit.previousVisitReference,
    r1.reference,
  );
  assert.equal(
    await db.vehicleVisit.count({ where: { truckKey: "AFN4821", locationId: site.id } }),
    2,
  );
  ok("return linked");
  // Offline record uploaded late is marked.
  const late = await applyVehicleCommand(
    device.id,
    arrive({ truckRegistration: "LATE 1", capturedAt: iso(40 * 60_000) }),
  );
  assert.ok(late.flags.includes("LATE_UPLOAD"));
  ok("late upload");

  // 6. Supervisor annotations append; they never rewrite readings.
  await annotateVisit(user, late.visitId, {
    note: "Driver gave the wrong name",
    driverName: "Rudo Chari",
  });
  const lv = await db.vehicleVisit.findUniqueOrThrow({
    where: { id: late.visitId },
    include: { events: { orderBy: { occurredAt: "asc" } } },
  });
  assert.equal(lv.driverName, "Rudo Chari");
  assert.equal(lv.events.length, 2);
  assert.match(lv.events[1].note ?? "", /Tendai Moyo → Rudo Chari/);
  assert.equal(lv.events[0].odometerKm, 120_000);
  assert.equal(
    (
      await db.integrationEvent.findFirstOrThrow({
        where: { aggregateId: late.visitId, sequence: 2 },
      })
    ).type,
    "vehicle.updated",
  );
  await assert.rejects(() => annotateVisit(user, late.visitId, { note: "  " }), /Explain/);
  ok("annotation");

  // 7. Dashboard: filters, exceptions, missing departure, supervisor scoping.
  const otherArrival = await applyVehicleCommand(
    device2.id,
    arrive({ sessionId: session2.id, checkpointId: gate2.id, truckRegistration: "OTH 9" }),
  );
  await db.vehicleVisit.update({
    where: { id: late.visitId },
    data: { arrivedAt: new Date(Date.now() - 30 * 3600_000) },
  });
  const dash = await vehicleDashboard(user, {});
  assert.ok(
    dash.rows.every((r) => r.locationId === site.id),
    "supervisor sees only assigned sites",
  );
  assert.ok(!dash.rows.some((r) => r.truckRegistration === "OTH 9"));
  assert.equal((await vehicleDashboard(user, { q: "afn 4821" })).rows.length, 2);
  assert.equal((await vehicleDashboard(user, { status: "DEPARTED" })).rows.length, 1);
  const exc = await vehicleDashboard(user, { exceptionsOnly: true });
  assert.ok(
    exc.rows.find((r) => r.truckRegistration === "LATE 1")!.flags.includes("MISSING_DEPARTURE"),
  );
  assert.ok(exc.counts.exceptions >= 2);
  await assert.rejects(() => visitDetail(user, otherArrival.reference), /not assigned/);
  const detail = await visitDetail(user, rt.reference);
  assert.equal(detail.previous, r1.reference);
  ok("dashboard");

  // 7b. An incident queues its audit event in the same transaction.
  const inc = await createIncident({
    guardId: guard.id,
    locationId: site.id,
    category: "THEFT",
    severity: "HIGH",
    description: "Fence cut at the loading bay",
    source: "ADMIN",
  });
  const incEvent = await db.integrationEvent.findFirstOrThrow({
    where: { aggregateType: "Incident", aggregateId: inc.id },
  });
  assert.equal(incEvent.type, "security.incident_recorded");
  const incPayload = incEvent.payload as {
    incident: { number: string; category: string };
    site: { name: string };
  };
  assert.equal(incPayload.incident.number, inc.incidentNo);
  assert.equal(incPayload.site.name, "Fixture warehouse");
  assert.ok(!JSON.stringify(incEvent.payload).includes(guard.id));
  ok("incident event");

  // 8. Delivery: signed, in order, parked on refusal, retryable, rotation-friendly.
  let mode: "outage" | "ok" | "reject" = "outage";
  const received: {
    type: string;
    id: string;
    verified: boolean;
    viaPrevious: boolean;
    previousValid: boolean;
  }[] = [];
  const NEW = "n".repeat(40),
    OLD = "o".repeat(40);
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const h = req.headers;
    const ts = String(h["x-crisis-timestamp"]);
    const direct = verifyGateSignature(NEW, String(h["x-crisis-signature"]), ts, raw);
    const rotated = verifyGateSignatureAny(
      OLD,
      {
        signature: String(h["x-crisis-signature"]),
        previous: String(h["x-crisis-signature-previous"] ?? ""),
      },
      ts,
      raw,
    );
    received.push({
      type: String(h["x-crisis-event"]),
      id: body.eventId,
      verified: direct,
      viaPrevious: !direct && rotated,
      previousValid: verifyGateSignature(
        OLD,
        String(h["x-crisis-signature-previous"] ?? ""),
        ts,
        raw,
      ),
    });
    assert.equal(body.eventId, body.deliveryId);
    if (mode === "outage") {
      res.writeHead(503);
      res.end();
      return;
    }
    if (mode === "reject") {
      res.writeHead(400);
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ accepted: true, deliveryId: body.deliveryId }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.GATE_OUTBOUND_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.GATE_OUTBOUND_TOKEN = "vehicle-test-outbound-token-more-than-32-chars";
  process.env.GATE_OUTBOUND_SIGNING_SECRET = NEW;
  process.env.GATE_ALLOW_LOCAL_TEST = "true";
  try {
    await deliverIntegrationEvents(20);
    const first = await db.integrationEvent.findFirstOrThrow({
      where: { aggregateId: r1.visitId, sequence: 1 },
    });
    const second = await db.integrationEvent.findFirstOrThrow({
      where: { aggregateId: r1.visitId, sequence: 2 },
    });
    assert.equal(first.status, "FAILED");
    assert.equal(second.attempts, 0, "a later event never overtakes an earlier unsent one");
    assert.equal(
      await db.vehicleVisit.count({ where: { id: r1.visitId } }),
      1,
      "a failing receiver never blocks recording",
    );
    ok("outage + ordering");
    mode = "ok";
    await db.integrationEvent.updateMany({
      where: { status: "FAILED" },
      data: { nextAttemptAt: new Date(0) },
    });
    await deliverIntegrationEvents(20);
    await db.integrationEvent.updateMany({
      where: { status: "FAILED" },
      data: { nextAttemptAt: new Date(0) },
    });
    await deliverIntegrationEvents(20);
    const order = received.filter((x) => x.id === first.id || x.id === second.id);
    assert.ok(order.length >= 2 && order.every((x) => x.verified));
    assert.equal(
      (await db.integrationEvent.findUniqueOrThrow({ where: { id: second.id } })).status,
      "SENT",
    );
    assert.equal(
      (await db.integrationEvent.findUniqueOrThrow({ where: { id: first.id } })).status,
      "SENT",
    );
    ok("delivered in order, signed");
    // Rotation: the receiver still on the old secret verifies through the previous-secret header.
    process.env.GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS = OLD;
    const extra = await applyVehicleCommand(device.id, arrive({ truckRegistration: "ROT 1" }));
    const before = received.length;
    await deliverIntegrationEvents(20);
    const extraEvent = await db.integrationEvent.findFirstOrThrow({
      where: { aggregateId: extra.visitId },
    });
    const hit = received.slice(before).find((x) => x.id === extraEvent.id);
    assert.ok(hit && hit.verified && !hit.viaPrevious);
    assert.ok(hit.previousValid, "the previous-secret signature must verify with the old secret");
    const asOld = verifyGateSignatureAny(OLD, { signature: "v1=bad", previous: "" }, "1", "x");
    assert.equal(asOld, false);
    assert.ok(
      received.slice(before).some((x) => x.verified),
      "primary verifies",
    );
    delete process.env.GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS;
    ok("rotation header");
    // A refused record is parked and alerted; an operator retry gives it a fresh start.
    mode = "reject";
    const bad = await applyVehicleCommand(device.id, arrive({ truckRegistration: "REJ 1" }));
    await deliverIntegrationEvents(20);
    const parked = await db.integrationEvent.findFirstOrThrow({
      where: { aggregateId: bad.visitId },
    });
    assert.ok(parked.deadAt);
    assert.ok(
      await db.notification.findFirst({ where: { title: "Integration event needs attention" } }),
    );
    const n = await db.integrationAttempt.count({ where: { eventId: parked.id } });
    await deliverIntegrationEvents(20);
    assert.equal(await db.integrationAttempt.count({ where: { eventId: parked.id } }), n);
    mode = "ok";
    assert.equal(await retryIntegrationEvent(parked.id), true);
    await deliverIntegrationEvents(20);
    assert.equal(
      (await db.integrationEvent.findUniqueOrThrow({ where: { id: parked.id } })).status,
      "SENT",
    );
    assert.equal(
      await retryIntegrationEvent(parked.id),
      false,
      "a delivered event cannot be retried",
    );
    ok("park + retry");
  } finally {
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
  }

  // 8b. The handbook's reference receiver, run for real against events from the real queue.
  {
    const dir = mkdtempSync(path.join(tmpdir(), "receiver-"));
    const dbFile = path.join(dir, "inventory.sqlite");
    const port = 4300 + Math.floor(Math.random() * 500);
    const TOKEN = "r".repeat(40);
    const SECRET = "q".repeat(40);
    const child = spawn(process.execPath, ["--no-warnings", "docs/examples/receiver.mjs"], {
      env: { ...process.env, TOKEN, SECRET, DB: dbFile, PORT: String(port) },
      stdio: "ignore",
    });
    try {
      for (let i = 0; i < 50; i++) {
        try {
          await fetch(`http://127.0.0.1:${port}/`);
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      process.env.GATE_OUTBOUND_URL = `http://127.0.0.1:${port}`;
      process.env.GATE_OUTBOUND_TOKEN = TOKEN;
      process.env.GATE_OUTBOUND_SIGNING_SECRET = SECRET;
      process.env.GATE_ALLOW_LOCAL_TEST = "true";
      const inc2 = await createIncident({
        guardId: guard.id,
        locationId: site.id,
        category: "THEFT",
        severity: "HIGH",
        description: "Gate left open overnight",
        source: "ADMIN",
      });
      const hb = await applyVehicleCommand(
        device.id,
        arrive({ truckRegistration: "DOC 1", odometerKm: 5000 }),
      );
      await applyVehicleCommand(device.id, depart(hb.visitId, { odometerKm: 5030, fuel: "HALF" }));
      await db.integrationEvent.updateMany({
        where: { status: { not: "SENT" } },
        data: { nextAttemptAt: new Date(0), deadAt: null },
      });
      for (let i = 0; i < 6; i++) await deliverIntegrationEvents(20);
      const store = new DatabaseSync(dbFile);
      const row = store
        .prepare(
          "select status, departure_odometer d, arrival_odometer a from vehicle_visits where reference=?",
        )
        .get(hb.reference) as { status: string; d: number; a: number };
      assert.deepEqual({ ...row }, { status: "DEPARTED", d: 5030, a: 5000 });
      const incRow = store
        .prepare("select category from incidents where number=?")
        .get(inc2.incidentNo) as { category: string } | undefined;
      assert.equal(incRow?.category, "THEFT");
      const processed = (
        store.prepare("select count(*) c from processed_events").get() as { c: number }
      ).c;
      assert.ok(processed >= 3);
      // A repeat of an event it already holds is acknowledged and applied once.
      const held = await db.integrationEvent.findFirstOrThrow({
        where: { aggregateId: hb.visitId, sequence: 1 },
      });
      const body = JSON.stringify({
        deliveryId: held.id,
        eventId: held.id,
        ...(held.payload as object),
      });
      const ts = Math.floor(Date.now() / 1000);
      const post = (b: string, secret = SECRET) =>
        fetch(`http://127.0.0.1:${port}/`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKEN}`,
            "x-crisis-timestamp": String(ts),
            "x-crisis-signature": signGateBody(secret, ts, b),
          },
          body: b,
        });
      const again = await post(body);
      assert.equal(again.status, 200);
      assert.equal(
        (store.prepare("select count(*) c from processed_events").get() as { c: number }).c,
        processed,
      );
      assert.equal((await post(body, "x".repeat(40))).status, 401, "a bad signature is refused");
      store.close();
    } finally {
      child.kill();
    }
    ok("handbook receiver");
  }

  // 9. External read API: token, scope, cursor, no internal ids.
  process.env.GATE_INBOUND_TOKEN = "vehicle-test-inbound-token-more-than-32-chars";
  process.env.GATE_INBOUND_SITE_IDS = site.id;
  const req = (path: string, auth = true) =>
    new Request(`http://localhost${path}`, {
      headers: auth ? { authorization: `Bearer ${process.env.GATE_INBOUND_TOKEN}` } : {},
    });
  assert.equal((await listRoute(req("/api/integration/v1/vehicle-visits", false))).status, 401);
  const page1 = await (await listRoute(req("/api/integration/v1/vehicle-visits?limit=2"))).json();
  assert.equal(page1.items.length, 2);
  assert.ok(page1.nextCursor);
  const page2 = await (
    await listRoute(req(`/api/integration/v1/vehicle-visits?limit=2&cursor=${page1.nextCursor}`))
  ).json();
  assert.ok(page2.items.length >= 1);
  const seen = new Set(
    [...page1.items, ...page2.items].map((i: { reference: string }) => i.reference),
  );
  assert.equal(seen.size, page1.items.length + page2.items.length, "pages never repeat a record");
  const all = JSON.stringify([page1, page2]);
  for (const leak of [guard.id, session.id, device.id, "guardId", "sessionId"])
    assert.ok(!all.includes(leak), `read API must not expose ${leak}`);
  assert.ok(!all.includes("OTH 9"), "other site's records are out of scope");
  const one = await oneRoute(req(`/api/integration/v1/vehicle-visits/${rt.reference}`), {
    params: Promise.resolve({ reference: rt.reference }),
  });
  assert.equal(one.status, 200);
  assert.equal((await one.json()).previousVisitReference, r1.reference);
  assert.equal(
    (
      await oneRoute(req(`/api/integration/v1/vehicle-visits/${otherArrival.reference}`), {
        params: Promise.resolve({ reference: otherArrival.reference }),
      })
    ).status,
    404,
  );
  assert.equal(
    (await listRoute(req("/api/integration/v1/vehicle-visits?updatedAfter=nonsense"))).status,
    400,
  );
  ok("external read API");
  void guard2;
  void other;
  console.log(
    `PASS: ${checks} vehicle integration groups (${url.pathname.slice(1)}). All fixtures are isolated.`,
  );
}
main()
  .finally(() => db.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
