#!/usr/bin/env node
/**
 * Reference webhook receiver for the Omega / Crisis Security platform. Node 22+, no npm packages.
 *
 *   TOKEN=... SECRET=... [SECRET_PREVIOUS=...] [DB=inventory.sqlite] [PORT=4020] node receiver.mjs
 *
 * It does what every receiver must:
 *   1. verifies the bearer token, the HMAC signature (over the RAW body) and the timestamp window;
 *   2. stores the event id and applies the change in ONE database transaction;
 *   3. acknowledges only afterwards, and acknowledges a repeat the same way without applying it twice;
 *   4. ignores an older event for a record it has already moved past.
 *
 * SQLite stands in for your own database. Swap the SQL; keep the shape.
 */
import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const {
  TOKEN = "",
  SECRET = "",
  SECRET_PREVIOUS = "",
  DB = "inventory.sqlite",
  PORT = "4020",
} = process.env;
if (TOKEN.length < 32 || SECRET.length < 32) {
  console.error("Set TOKEN and SECRET (32+ characters each).");
  process.exit(1);
}

const db = new DatabaseSync(DB);
db.exec(`
  create table if not exists processed_events (event_id text primary key, type text not null, aggregate text not null, sequence integer, received_at text not null);
  create table if not exists vehicle_visits (reference text primary key, truck text, driver text, company text, status text, arrived_at text, departed_at text,
    arrival_odometer integer, departure_odometer integer, arrival_fuel text, departure_fuel text, flags text, previous_reference text, last_sequence integer);
  create table if not exists stock_movements (movement_id text primary key, reference text, direction text, status text, effect text, items text, last_sequence integer);
  create table if not exists incidents (number text primary key, category text, severity text, description text, site text, occurred_at text);
`);

const safeEqual = (a, b) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Token, timestamp window and signature. During a secret rotation the sender signs twice; either one is enough. */
function authentic(headers, raw) {
  if (!safeEqual(String(headers.authorization ?? ""), `Bearer ${TOKEN}`)) return false;
  const ts = String(headers["x-crisis-timestamp"] ?? "");
  if (!/^\d{9,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const sign = (key) => "v1=" + createHmac("sha256", key).update(`${ts}.${raw}`).digest("hex");
  const keys = [SECRET, SECRET_PREVIOUS].filter((k) => k.length >= 32);
  return keys.some((k) =>
    [headers["x-crisis-signature"], headers["x-crisis-signature-previous"]].some(
      (h) => h && safeEqual(sign(k), String(h)),
    ),
  );
}

const handlers = {
  "vehicle.arrived": vehicleUpsert,
  "vehicle.returned": vehicleUpsert,
  "vehicle.departed": vehicleUpsert,
  "vehicle.updated": vehicleUpsert,
  "security.incident_recorded"(e) {
    db.prepare("insert or ignore into incidents values (?,?,?,?,?,?)").run(
      e.incident.number,
      e.incident.category,
      e.incident.severity,
      e.incident.description,
      e.site?.name ?? null,
      e.occurredAt,
    );
  },
  "gate.decision.v1"(e) {
    // Only an APPROVED decision moves stock. A rejected one is recorded for the audit trail and changes nothing.
    const effect =
      e.status !== "APPROVED"
        ? "none"
        : e.inventoryEvents.includes("inventory.stock_received")
          ? "increase"
          : "decrease";
    const items = JSON.stringify((e.observed ?? e.expected)?.items ?? []);
    db.prepare(
      "insert into stock_movements values (?,?,?,?,?,?,?) on conflict(movement_id) do update set status=excluded.status, effect=excluded.effect, items=excluded.items, last_sequence=excluded.last_sequence",
    ).run(
      e.movementId,
      e.externalReference ?? e.reference,
      e.direction,
      e.status,
      effect,
      items,
      e.sequence,
    );
  },
};

function vehicleUpsert(e) {
  const v = e.visit,
    a = e.arrival,
    d = e.departure;
  db.prepare(
    `insert into vehicle_visits values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    on conflict(reference) do update set driver=excluded.driver, company=excluded.company, status=excluded.status, departed_at=excluded.departed_at,
      arrival_odometer=excluded.arrival_odometer, departure_odometer=excluded.departure_odometer, arrival_fuel=excluded.arrival_fuel, departure_fuel=excluded.departure_fuel,
      flags=excluded.flags, last_sequence=excluded.last_sequence`,
  ).run(
    v.reference,
    v.truckRegistration,
    v.driver.name,
    v.transportCompany,
    v.status,
    v.arrivedAt,
    v.departedAt,
    a?.odometerKm ?? null,
    d?.odometerKm ?? null,
    a?.fuel ?? null,
    d?.fuel ?? null,
    JSON.stringify(e.flags ?? []),
    v.previousVisitReference,
    e.sequence,
  );
}

/** Returns what to answer. Everything that changes data happens inside the one transaction below. */
function applyEvent(event) {
  if (!event?.deliveryId || !handlers[event.event])
    return { status: 400, body: { accepted: false, retryable: false } };
  const aggregate = String(event.visit?.id ?? event.incident?.id ?? event.movementId);
  db.exec("begin immediate");
  try {
    const seen = db
      .prepare("select 1 from processed_events where event_id=?")
      .get(event.deliveryId);
    if (!seen) {
      const last =
        db.prepare("select max(sequence) s from processed_events where aggregate=?").get(aggregate)
          ?.s ?? 0;
      // An event older than one already applied is stale: keep the record of it, change nothing.
      if (!(event.sequence && event.sequence <= last)) handlers[event.event](event);
      db.prepare("insert into processed_events values (?,?,?,?,?)").run(
        event.deliveryId,
        event.event,
        aggregate,
        event.sequence ?? null,
        new Date().toISOString(),
      );
    }
    db.exec("commit");
  } catch (err) {
    db.exec("rollback");
    console.error("could not store event", event.deliveryId, err.message);
    return { status: 503, body: { accepted: false, retryable: true } }; // the sender retries
  }
  return { status: 200, body: { accepted: true, deliveryId: event.deliveryId } };
}

createServer(async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 200_000) return reply(413, { error: "Too large" });
  }
  if (!authentic(req.headers, raw)) return reply(401, { error: "Bad signature" });
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return reply(400, { accepted: false, retryable: false });
  }
  if (event.event === "gate.ping.v1")
    return reply(200, { accepted: true, deliveryId: event.deliveryId });
  const out = applyEvent(event);
  reply(out.status, out.body);
}).listen(Number(PORT), "127.0.0.1", () =>
  console.log(`Receiver on http://127.0.0.1:${PORT}/ storing to ${DB}`),
);
