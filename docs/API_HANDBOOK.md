# Integration handbook: guard platform ↔ inventory and stock system

Version 1 · for the developer of the external inventory and stock system.

This handbook is enough to build the integration without reading the platform source. Everything in it exists:
the endpoints are in [`openapi/integration-v1.yaml`](openapi/integration-v1.yaml) (OpenAPI 3.1, checked against the
routes by an automated test), the JSON examples are real output of the platform, and the receiver in section 6 is
run against real events by the platform's own test suite.

> This file is generated from `API_HANDBOOK.src.md` by `npm run docs:handbook`. Edit the source, not this file.

## 1. Architecture overview

```
Guard phone ──(retried until stored)──▶ PLATFORM ──▶ Portal (supervisors)
                                          │   ▲
     signed webhooks (durable queue)      │   │  bearer-authenticated API
                                          ▼   │
                                      YOUR SYSTEM
```

| Component            | Role                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| Guard app (Android)  | Records patrols, stock movements, trucks and incidents. Keeps every record on the phone until sent.     |
| Platform (portal)    | Validates, stores, and shows records. Writes an outbound event in the same transaction as each record.  |
| Event queue          | Durable. Sends events to you with retries, in order per record. A slow or down receiver never blocks a guard. |
| Your system          | Receives events (webhooks), and may call the API to announce, check, withdraw and reconcile.           |

**Data flow for a truck:** guard records arrival → platform stores the visit and queues `vehicle.arrived` (or
`vehicle.returned` if the truck has been here before) → you receive it. Departure queues `vehicle.departed`. A
supervisor's correction queues `vehicle.updated`. Stock decisions flow the same way as `gate.decision.v1`; incidents
as `security.incident_recorded`.

**Authentication model (two directions, two secrets each):**

| Direction        | Bearer token (who you are)  | Signing secret (the body was not changed) |
| ---------------- | --------------------------- | ------------------------------------------ |
| Platform → you   | `GATE_OUTBOUND_TOKEN`       | `GATE_OUTBOUND_SIGNING_SECRET`             |
| You → platform   | `GATE_INBOUND_TOKEN`        | `GATE_INBOUND_SIGNING_SECRET` (optional)   |

All values are 32+ random characters agreed out of band (`openssl rand -hex 32`). Your connection is also limited to
the sites listed in `GATE_INBOUND_SITE_IDS`.

**What the platform guarantees:** every event is delivered at least once; events for one record arrive in order;
a repeat carries the same `eventId`; nothing is lost while you are down. **What you must do:** store the `eventId`,
apply once, acknowledge only afterwards.

## 2. Getting connected

Ask the platform administrator to set (Vercel → Environment Variables):

| Variable                              | Meaning                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `GATE_OUTBOUND_URL`                   | Your HTTPS webhook URL                                                      |
| `GATE_OUTBOUND_TOKEN`                 | Sent to you as `Authorization: Bearer …`                                    |
| `GATE_OUTBOUND_SIGNING_SECRET`        | You verify signatures with it                                               |
| `GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS` | Only during a rotation (section 5.5)                                      |
| `GATE_INBOUND_TOKEN`                  | You send it to the platform API                                             |
| `GATE_INBOUND_SITE_IDS`               | Comma-separated platform site ids you may use                               |
| `GATE_INBOUND_SIGNING_SECRET`         | Optional: when set, your API calls must be signed too                       |
| `GATE_MAX_ATTEMPTS`                   | Attempts before an administrator is alerted (default 20)                    |

Then an administrator opens **Integrations** in the portal and presses **Send test**. You receive a signed
`gate.ping.v1`; acknowledge it and change nothing. Plain `http://` is refused except for local testing.

## 3. API reference

Base URL: `https://<portal domain>`. Every call needs `Authorization: Bearer <GATE_INBOUND_TOKEN>` and
`Content-Type: application/json` where there is a body. Bodies are limited to 100 KB. If
`GATE_INBOUND_SIGNING_SECRET` is set, also send `x-crisis-timestamp` and `x-crisis-signature` (section 5.2).

Error bodies are always `{ "error": "<message>" }`.

| Status | Meaning                                                                    |
| ------ | -------------------------------------------------------------------------- |
| 400    | Invalid body or parameter. The message says what to fix.                   |
| 401    | Wrong or missing token, or a bad or stale signature.                       |
| 403    | The site is not enabled for your connection.                               |
| 404    | Unknown reference, or a site that does not exist or is not active.         |
| 409    | Conflict (details below).                                                  |
| 413    | Body over 100 KB.                                                          |
| 429    | Too many requests. Wait and retry. Limits: 90 requests/minute per source address and 240/minute per connection. |

### 3.1 `POST /api/gate/inbound` — announce an expected stock movement

A guard can then find it by reference or vehicle registration and check the goods against it. Safe to repeat: the
same `reference` with identical details returns the existing record; with different details it is a `409`.

Request:

```json
{
  "reference": "INV-2291",
  "locationId": "<platform site id>",
  "direction": "DEPARTURE",
  "details": {
    "category": "MAIZE",
    "items": [{ "name": "Maize, white", "description": "", "quantity": 25, "unit": "bags" }],
    "party": "Tafara Grain Traders",
    "place": "Zimplow Mill",
    "occurredAt": "2026-11-30T08:00:00.000Z",
    "vehicleType": "TRUCK",
    "registration": "AFN 4821",
    "deliveryNote": "DN-20418",
    "note": ""
  }
}
```

Validation: `reference` 1–100 characters; `direction` is `ARRIVAL` or `DEPARTURE`; `items` 1–40 lines, each with a
`name`, a `quantity` above zero and a `unit`; `category` is `MAIZE`, `MACHINERY` or `OTHER` (then at least one item
needs a `description`); `vehicleType` is `NONE`, `TRUCK`, `CAR`, `BIKE` or `OTHER`; a vehicle needs a
`registration`; `occurredAt` is ISO 8601.

Response `200`:

```json
{
  "movementId": "cmx…",
  "reference": "INV-2291",
  "direction": "DEPARTURE",
  "status": "PENDING",
  "version": 1,
  "reason": null,
  "decidedAt": null,
  "decidedByRole": null,
  "correctionOf": null,
  "delivery": null
}
```

Errors: `403` site not in your list · `404` site missing or inactive · `409` reference exists with different details.

### 3.2 `GET /api/gate/inbound/{reference}` — state of a movement you announced

Returns the same shape as above. `status` is `PENDING` (not yet checked), `REVIEW` (a supervisor must decide),
`APPROVED`, `REJECTED` or `CANCELLED`. `delivery.status` is `PENDING`, `SENDING`, `SENT`, `FAILED` or
`NEEDS_ATTENTION`. Use it to reconcile if you suspect a missed event. It never reveals guard, session or device ids.
`404` for an unknown reference or a site outside your list.

### 3.3 `POST /api/gate/inbound/{reference}/cancel` — withdraw it

Body (optional): `{ "reason": "Truck did not leave" }`. Only possible while no guard has checked it. Repeating the
call is harmless. `409` once a guard has checked it: raise it with a supervisor instead.

### 3.4 `GET /api/integration/v1/vehicle-visits` — vehicle records, for catching up

The same facts the webhooks carry, oldest change first. Use it after an outage on your side, or to seed a new
system.

| Query          | Meaning                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `updatedAfter` | ISO 8601 time. Only visits changed after it.                                    |
| `cursor`       | The `nextCursor` of the previous page.                                          |
| `status`       | `INSIDE` or `DEPARTED`.                                                         |
| `limit`        | 1–100, default 50.                                                              |

```bash
curl -s "https://PORTAL/api/integration/v1/vehicle-visits?updatedAfter=2026-11-30T00:00:00Z&limit=50" \
  -H "Authorization: Bearer $GATE_INBOUND_TOKEN"
```

Response: `{ "items": [ <visit>, … ], "nextCursor": "…" | null }`. Keep requesting with the `nextCursor` until it is
`null`. A visit looks like:

```json
{
  "reference": "VM-20261130-ABCDE",
  "status": "DEPARTED",
  "site": { "id": "…", "name": "Harare Warehouse 2" },
  "truckRegistration": "AFN 4821",
  "trailerRegistration": "TR 77",
  "vehicleType": "TRUCK",
  "driver": { "name": "Tendai Moyo", "idNumber": "63-123456X63" },
  "transportCompany": "Tafara Haulage",
  "purpose": "Deliver maize",
  "destination": "Warehouse 2",
  "previousVisitReference": null,
  "arrivedAt": "2026-11-30T08:42:10.000Z",
  "departedAt": "2026-11-30T09:57:44.000Z",
  "arrival": { "fuel": "HALF", "odometerKm": 120000, "note": null, "flags": [] },
  "departure": { "fuel": "QUARTER", "odometerKm": 120012, "driverConfirmed": true, "cargoReference": "DN-20418", "destination": "Harare", "note": null, "flags": [] },
  "derived": { "minutesOnSite": 75, "odometerDeltaKm": 12, "fuelLevelChange": -1 },
  "updatedAt": "2026-11-30T09:57:44.000Z"
}
```

### 3.5 `GET /api/integration/v1/vehicle-visits/{reference}` — one visit

Same object. `404` for an unknown reference or one outside your sites.

## 4. Webhooks (platform → you)

### 4.1 Delivery contract

`POST` to your URL, `Content-Type: application/json`, within a 10-second timeout, redirects not followed.

| Header                        | Value                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `authorization`               | `Bearer <GATE_OUTBOUND_TOKEN>`                                                      |
| `x-crisis-event`              | The event type, for example `vehicle.departed`                                      |
| `x-crisis-timestamp`          | Unix seconds                                                                        |
| `x-crisis-signature`          | `v1=` + hex HMAC-SHA256 of `${timestamp}.${rawBody}`                                |
| `x-crisis-signature-previous` | Only during a secret rotation: the same, signed with the previous secret            |
| `idempotency-key`             | The `eventId`                                                                        |
| `x-crisis-delivery`           | The `eventId`                                                                        |
| `x-request-id`                | Unique per attempt, for your logs                                                    |

Every body carries this envelope:

| Field           | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `deliveryId` / `eventId` | Unique per event, **identical on every retry**. Your idempotency key.          |
| `event`         | The type (table below)                                                                  |
| `schemaVersion` | `1`. Fields may be added within a version; a breaking change is a new version.          |
| `sequence`      | Order within one record (a vehicle visit, an incident, a stock movement). Apply in order. |
| `occurredAt`    | When it happened, ISO 8601 UTC. `receivedAt` (vehicle events) is when the platform got it: later for records captured offline. |

**Acknowledge** with HTTP 200 and `{ "accepted": true, "deliveryId": "<same id>" }`, only after you have stored the
event. Anything else is a failure:

| You answer                                                          | The platform                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------- |
| `2xx` with `accepted: true` and the same `deliveryId`               | Marks it delivered                                        |
| `2xx` without that acknowledgement                                  | Treats it as not delivered and retries                    |
| `5xx`, timeout, network error, `401 403 404 408 409 423 425 429`   | Retries with backoff                                      |
| Any other `4xx`, or `{ "accepted": false, "retryable": false }`     | Parks it immediately and alerts an administrator          |
| Still failing after `GATE_MAX_ATTEMPTS` (default 20)                | Parks it and alerts an administrator                      |

Backoff after each failed attempt: 1 min, 2 min, 4 min, 8 min … doubling to a 1 hour cap, each with ±20 % jitter. A later event for the same record is
**not sent** until the earlier one is acknowledged, so you never see them out of order. An administrator can retry a
parked event from **Integrations**; it gets a fresh set of attempts.

### 4.2 Event catalogue

| Event                         | Sent when                                                                  |
| ----------------------------- | -------------------------------------------------------------------------- |
| `vehicle.arrived`             | A truck is recorded entering for the first time                            |
| `vehicle.returned`            | A truck that left earlier is recorded entering again (`previousVisitReference` links the visits) |
| `vehicle.departed`            | A truck is recorded leaving                                                |
| `vehicle.updated`             | A supervisor adds a note or corrects descriptive details                   |
| `gate.decision.v1`            | A stock movement is approved or rejected at the gate (see 4.3)             |
| `security.incident_recorded`  | An incident is recorded by any route (guard app, SMS, portal)              |
| `gate.ping.v1`                | An administrator pressed **Send test**. Acknowledge, change nothing.       |

**Fuel** is a gauge reading: `FULL`, `THREE_QUARTER`, `HALF`, `QUARTER`, `RESERVE`. `derived.fuelLevelChange` counts
gauge steps (`FULL`=4 … `RESERVE`=0). **Flags** mark readings a supervisor should look at; the record is still kept:

| Flag                            | Meaning                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `ODOMETER_DECREASED`            | Departure reading is below the arrival reading               |
| `ODOMETER_BELOW_LAST_DEPARTURE` | A returning truck's reading is below when it last left       |
| `FUEL_INCREASED_ON_SITE`        | More fuel leaving than arriving                              |
| `LATE_UPLOAD`                   | Recorded offline, reached the platform more than 15 minutes later |

The arrival record is never overwritten: departure and corrections are separate events, so you can always reconstruct
exactly what was recorded and when.

#### `vehicle.arrived`

```json
{
  "deliveryId": "evt_001",
  "eventId": "evt_001",
  "event": "vehicle.arrived",
  "schemaVersion": 1,
  "sequence": 1,
  "occurredAt": "2026-11-30T10:52:36.231Z",
  "receivedAt": "2026-11-30T10:54:36.235Z",
  "site": {
    "id": "id_002",
    "name": "Harare Warehouse 2"
  },
  "recordedBy": {
    "kind": "GUARD",
    "name": "Rudo Chari",
    "guardNo": "G-014"
  },
  "visit": {
    "id": "id_003",
    "driver": {
      "name": "Tendai Moyo",
      "idNumber": "63-123456X63"
    },
    "status": "INSIDE",
    "purpose": "Deliver maize",
    "arrivedAt": "2026-11-30T10:52:36.231Z",
    "reference": "VM-20261130-M57XR",
    "departedAt": null,
    "destination": "Warehouse 2",
    "vehicleType": "TRUCK",
    "transportCompany": "Tafara Haulage",
    "truckRegistration": "REJ 1",
    "trailerRegistration": "TR 77",
    "previousVisitReference": null
  },
  "reading": {
    "fuel": "HALF",
    "odometerKm": 120000
  },
  "arrival": {
    "fuel": "HALF",
    "note": null,
    "odometerKm": 120000
  },
  "departure": null,
  "derived": {
    "minutesOnSite": null,
    "fuelLevelChange": null,
    "odometerDeltaKm": null
  },
  "flags": [],
  "note": null
}
```

#### `vehicle.returned`

```json
{
  "deliveryId": "evt_004",
  "eventId": "evt_004",
  "event": "vehicle.returned",
  "schemaVersion": 1,
  "sequence": 1,
  "occurredAt": "2026-11-30T10:54:06.007Z",
  "receivedAt": "2026-11-30T10:54:36.011Z",
  "site": {
    "id": "id_002",
    "name": "Harare Warehouse 2"
  },
  "recordedBy": {
    "kind": "GUARD",
    "name": "Rudo Chari",
    "guardNo": "G-014"
  },
  "visit": {
    "id": "id_005",
    "driver": {
      "name": "Tendai Moyo",
      "idNumber": "63-123456X63"
    },
    "status": "INSIDE",
    "purpose": "Deliver maize",
    "arrivedAt": "2026-11-30T10:54:06.007Z",
    "reference": "VM-20261130-43G87",
    "departedAt": null,
    "destination": "Warehouse 2",
    "vehicleType": "TRUCK",
    "transportCompany": "Tafara Haulage",
    "truckRegistration": "AFN 4821",
    "trailerRegistration": "TR 77",
    "previousVisitReference": "VM-20261130-JSW2F"
  },
  "reading": {
    "fuel": "HALF",
    "odometerKm": 119000
  },
  "arrival": {
    "fuel": "HALF",
    "note": null,
    "odometerKm": 119000
  },
  "departure": null,
  "derived": {
    "minutesOnSite": null,
    "fuelLevelChange": null,
    "odometerDeltaKm": null
  },
  "flags": [
    "ODOMETER_BELOW_LAST_DEPARTURE"
  ],
  "note": null
}
```

#### `vehicle.departed`

```json
{
  "deliveryId": "evt_006",
  "eventId": "evt_006",
  "event": "vehicle.departed",
  "schemaVersion": 1,
  "sequence": 2,
  "occurredAt": "2026-11-30T10:53:35.983Z",
  "receivedAt": "2026-11-30T10:54:35.987Z",
  "site": {
    "id": "id_002",
    "name": "Harare Warehouse 2"
  },
  "recordedBy": {
    "kind": "GUARD",
    "name": "Rudo Chari",
    "guardNo": "G-014"
  },
  "visit": {
    "id": "id_007",
    "driver": {
      "name": "Tendai Moyo",
      "idNumber": "63-123456X63"
    },
    "status": "DEPARTED",
    "purpose": "Deliver maize",
    "arrivedAt": "2026-11-30T10:52:35.905Z",
    "reference": "VM-20261130-JSW2F",
    "departedAt": "2026-11-30T10:53:35.983Z",
    "destination": "Warehouse 2",
    "vehicleType": "TRUCK",
    "transportCompany": "Tafara Haulage",
    "truckRegistration": "AFN 4821",
    "trailerRegistration": "TR 77",
    "previousVisitReference": null
  },
  "reading": {
    "fuel": "FULL",
    "odometerKm": 119990
  },
  "arrival": {
    "fuel": "HALF",
    "note": null,
    "odometerKm": 120000
  },
  "departure": {
    "fuel": "FULL",
    "note": null,
    "odometerKm": 119990,
    "destination": "Harare",
    "cargoReference": "DN-20418",
    "driverConfirmed": true
  },
  "derived": {
    "minutesOnSite": 1,
    "fuelLevelChange": 2,
    "odometerDeltaKm": -10
  },
  "flags": [
    "ODOMETER_DECREASED",
    "FUEL_INCREASED_ON_SITE"
  ],
  "note": null
}
```

#### `vehicle.updated`

```json
{
  "deliveryId": "evt_008",
  "eventId": "evt_008",
  "event": "vehicle.updated",
  "schemaVersion": 1,
  "sequence": 2,
  "occurredAt": "2026-11-30T10:54:36.041Z",
  "receivedAt": "2026-11-30T10:54:36.042Z",
  "site": {
    "id": "id_002",
    "name": "Harare Warehouse 2"
  },
  "recordedBy": {
    "kind": "USER"
  },
  "visit": {
    "id": "id_009",
    "driver": {
      "name": "Rudo Chari",
      "idNumber": "63-123456X63"
    },
    "status": "INSIDE",
    "purpose": "Deliver maize",
    "arrivedAt": "2026-11-30T10:14:36.024Z",
    "reference": "VM-20261130-H4YVG",
    "departedAt": null,
    "destination": "Warehouse 2",
    "vehicleType": "TRUCK",
    "transportCompany": "Tafara Haulage",
    "truckRegistration": "LATE 1",
    "trailerRegistration": "TR 77",
    "previousVisitReference": null
  },
  "reading": {
    "fuel": null,
    "odometerKm": null
  },
  "arrival": {
    "fuel": "HALF",
    "note": null,
    "odometerKm": 120000
  },
  "departure": null,
  "derived": {
    "minutesOnSite": null,
    "fuelLevelChange": null,
    "odometerDeltaKm": null
  },
  "flags": [],
  "note": "Driver gave the wrong name\nDriver: Tendai Moyo \u2192 Rudo Chari"
}
```

#### `security.incident_recorded`

```json
{
  "deliveryId": "evt_010",
  "eventId": "evt_010",
  "event": "security.incident_recorded",
  "schemaVersion": 1,
  "sequence": 1,
  "occurredAt": "2026-11-30T10:54:36.086Z",
  "site": {
    "id": "id_002",
    "name": "Harare Warehouse 2"
  },
  "recordedBy": {
    "kind": "GUARD",
    "name": "Rudo Chari",
    "guardNo": "G-014"
  },
  "incident": {
    "id": "id_011",
    "number": "INC-2026-0003",
    "source": "ADMIN",
    "status": "OPEN",
    "category": "THEFT",
    "severity": "HIGH",
    "description": "Fence cut at the loading bay"
  }
}
```

### 4.3 Stock decisions: `gate.decision.v1`

The platform's existing stock event. `inventoryEvents` tells you what it means, so you can route on meaning:

| `status`    | `direction`  | `inventoryEvents`                                                       |
| ----------- | ------------ | ----------------------------------------------------------------------- |
| `APPROVED`  | `ARRIVAL`    | `inventory.transaction_approved`, `inventory.stock_received`            |
| `APPROVED`  | `DEPARTURE`  | `inventory.transaction_approved`, `inventory.stock_dispatched`          |
| `REJECTED`  | either       | `inventory.transaction_rejected`                                        |

Only an `APPROVED` decision should move stock. `observed` is what the guard physically checked; `expected` is what you
announced (`null` for a movement the guard recorded without notice); `discrepancies` lists the fields that differ. A
supervisor's amendment arrives as a **new** event with `correctionOf` set (the id of the movement it amends), always
after the original: reverse the original's effect, then apply the new one.

```json
{
  "deliveryId": "evt_001",
  "eventId": "evt_001",
  "event": "gate.decision.v1",
  "schemaVersion": 1,
  "sequence": 3,
  "occurredAt": "2026-11-30T10:58:08.723Z",
  "receivedAt": "2026-11-30T10:58:08.714Z",
  "movementId": "mov_002",
  "reference": "external:INV-2291",
  "externalReference": "INV-2291",
  "source": "EXTERNAL",
  "locationId": "site_003",
  "siteName": "Harare Warehouse 2",
  "direction": "DEPARTURE",
  "expected": {
    "note": "",
    "items": [
      {
        "name": "Maize",
        "unit": "bags",
        "quantity": 25,
        "description": ""
      },
      {
        "name": "Seed",
        "unit": "kg",
        "quantity": 10,
        "description": ""
      }
    ],
    "party": "Tafara Grain Traders",
    "place": "Zimplow Mill",
    "category": "MAIZE",
    "occurredAt": "2026-11-30T10:58:08.391Z",
    "vehicleType": "TRUCK",
    "deliveryNote": "",
    "registration": "TEST123"
  },
  "observed": {
    "note": "",
    "items": [
      {
        "name": "Maize",
        "unit": "bags",
        "quantity": 24,
        "description": ""
      }
    ],
    "party": "Tafara Grain Traders",
    "place": "Zimplow Mill",
    "category": "MAIZE",
    "occurredAt": "2026-11-30T10:58:08.391Z",
    "vehicleType": "TRUCK",
    "deliveryNote": "",
    "registration": "TEST123"
  },
  "discrepancies": [
    "items"
  ],
  "status": "APPROVED",
  "inventoryEvents": [
    "inventory.transaction_approved",
    "inventory.stock_dispatched"
  ],
  "reason": "Actual count of 24 accepted",
  "guard": {
    "name": "Rudo Chari",
    "guardNo": "G-014"
  },
  "checkpoint": {
    "name": "Gate"
  },
  "decidedByRole": "SUPERVISOR",
  "decisionAt": "2026-11-30T10:58:08.723Z",
  "capturedAt": "2026-11-30T10:58:08.473Z",
  "version": 3,
  "correctionOf": null
}
```

## 5. Security and reliability

### 5.1 API keys

Bearer tokens identify the caller. They are compared in constant time and never logged. Rotate them like passwords.

### 5.2 HMAC signatures and timestamp validation

Compute `HMAC-SHA256(secret, timestamp + "." + rawBody)`, hex-encoded, prefixed `v1=`. Use the **raw bytes** of the
body, before parsing. Reject the request if the timestamp is more than 300 seconds from your clock (this stops a
captured request being replayed), and compare signatures in constant time. The timestamp is inside the signed text, so
it cannot be changed without invalidating the signature.

### 5.3 Idempotency and duplicate prevention

The same event is always sent with the same `eventId`. Store it with a unique constraint **in the same transaction**
as the change you make, then acknowledge. A repeat finds the id and is acknowledged without being applied again. The
platform side is also idempotent: a guard's phone may upload the same record twice after a lost connection and the
platform stores it once.

### 5.4 Retries, failures and the audit trail

Events are written to a durable queue in the same transaction as the record they describe, so an event exists if and
only if its record does. Failures are logged per attempt (HTTP status, duration, a short reason) and shown in
**Integrations**. Response bodies from your system are never stored. Every record also has its own audit timeline in
the portal: who recorded it, on which phone-captured time, when the platform received it, and every correction.

### 5.5 Rotating the signing secret without downtime

1. Generate a new secret.
2. The platform administrator sets `GATE_OUTBOUND_SIGNING_SECRET` to the **new** value and
   `GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS` to the **old** one, then redeploys. From now on every request carries both
   `x-crisis-signature` (new) and `x-crisis-signature-previous` (old).
3. Your receiver accepts a request if **either** header verifies with a secret it knows (the reference receiver does).
   Switch it to the new secret.
4. When no more old-signed traffic matters, remove `GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS`.

Rotate bearer tokens the same way: agree the new value, update both sides, press **Send test**.

## 6. Integration examples (Node.js)

### 6.1 A complete receiver

Verifies the token, timestamp and signature; stores the event and applies it in one transaction; acknowledges only
afterwards; handles duplicates and stale events; processes vehicle arrivals, departures and returns, stock
decisions and incidents into an external database. It uses Node 22's built-in SQLite so it has no dependencies:
replace the SQL with your own database and keep the shape. Save it as `receiver.mjs`:

```js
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
```

Run it and point the platform at it:

```bash
TOKEN=$(openssl rand -hex 32) SECRET=$(openssl rand -hex 32) node receiver.mjs
# platform: GATE_OUTBOUND_URL=https://your-host/ GATE_OUTBOUND_TOKEN=$TOKEN GATE_OUTBOUND_SIGNING_SECRET=$SECRET
```

How it handles each case you asked about:

- **Receiving a webhook and verifying its signature:** `authentic()`.
- **Processing an incoming vehicle event:** `vehicle.arrived` / `vehicle.returned` → `vehicleUpsert` inserts the visit.
- **Processing a departure event:** `vehicle.departed` → the same upsert updates status, departure reading, fuel and flags.
- **Saving events into an external database:** the `processed_events`, `vehicle_visits`, `stock_movements` and `incidents` tables.
- **Responding successfully:** `{ "accepted": true, "deliveryId": … }` only after `commit`.
- **Handling duplicates:** `processed_events.event_id` is the primary key; a repeat finds it and is acknowledged.
- **Failing safely:** a database error rolls back and answers `503`, so the platform retries.

### 6.2 Calling the platform

```js
const BASE = "https://PORTAL";
const headers = { authorization: `Bearer ${process.env.GATE_INBOUND_TOKEN}`, "content-type": "application/json" };

// Announce an expected movement (safe to repeat)
const r = await fetch(`${BASE}/api/gate/inbound`, { method: "POST", headers, body: JSON.stringify(movement) });
if (!r.ok) throw new Error((await r.json()).error);

// Catch up on every vehicle visit changed since a time, page by page
async function* visitsSince(updatedAfter) {
  let cursor;
  do {
    const q = new URLSearchParams({ updatedAfter, limit: "100", ...(cursor ? { cursor } : {}) });
    const page = await (await fetch(`${BASE}/api/integration/v1/vehicle-visits?${q}`, { headers })).json();
    yield* page.items;
    cursor = page.nextCursor;
  } while (cursor);
}
```

If you set `GATE_INBOUND_SIGNING_SECRET`, add `x-crisis-timestamp` and
`x-crisis-signature = "v1=" + hmacSHA256Hex(secret, timestamp + "." + body)` to these calls.

## 7. Testing

Start with the receiver above and press **Send test** in **Integrations**. Then work through the checklist.

**Requests to try**

| Do this                                                      | Expect                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------ |
| `POST /api/gate/inbound` with a valid body                   | `200`, `status: "PENDING"`                                         |
| Repeat the same request                                      | `200`, the same `movementId`                                       |
| Repeat with a different quantity                             | `409`                                                              |
| Call without the token                                       | `401`                                                              |
| Use a site id not in your list                               | `403`                                                              |
| `GET /api/gate/inbound/INV-2291`                             | `200` with the current status                                      |
| `POST /api/gate/inbound/INV-2291/cancel` before any check    | `200`, `status: "CANCELLED"`; repeating is `200`                   |
| `GET …/vehicle-visits?updatedAfter=nonsense`                 | `400`                                                              |

**Receiver checklist**

- [ ] A request with a wrong signature, a wrong token or an old timestamp is refused with `401`.
- [ ] A valid event is stored once and acknowledged with the same `deliveryId`.
- [ ] Sending the same event twice changes nothing the second time and is still acknowledged.
- [ ] An error while storing answers `5xx` and the platform retries (stop your receiver, record a truck, start it
      again: the event arrives).
- [ ] Events for one visit are applied in `sequence` order; an older repeat is ignored.
- [ ] A `REJECTED` stock decision does not change stock.
- [ ] A correction (`correctionOf`) reverses the earlier decision.
- [ ] During a rotation, both signature headers are accepted.
- [ ] After downtime, `GET /api/integration/v1/vehicle-visits?updatedAfter=…` returns what you missed.
