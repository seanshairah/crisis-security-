# Implementation report: vehicle register, integration events and handbook

Date: 30 November 2026 · branch `claude/hopeful-edison-bt83cf` · pull request #9.

This report says what was built, how each part was verified, and what is **not** done. Verification levels:
**unit** (automated, no database), **integration** (real PostgreSQL, real HTTP receiver), **browser** (real Chromium
against the built app), **CI** (GitHub Actions), **device** (physical phone). No physical phone was available to me;
anything marked _device_ below was done by you or is still outstanding.

## Against the brief

| Section                                                   | Status                                                                                                                                                                                                                                                                                                                                                                                        | Evidence                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1. Mobile ↔ server communication                          | **Already working; not re-proven by me.** The app is native Android (not Capacitor), talks HTTPS only in release builds, authenticates with a device token, and keeps an offline ledger that syncs without duplicates. Your release phone report showed activation, sign-in, offline save, restart, upload-once on a Pixel 6 Pro through a temporary HTTPS tunnel.                            | device (yours)                                                     |
| 1. …on a different network against the production backend | **Not demonstrated.** Needs the production deployment (Vercel variables, Deployment Protection, redeploy) and a phone.                                                                                                                                                                                                                                                                        | blocked on you                                                     |
| 2. Patrol system                                          | **Exists; not re-audited this pass.** Server-side GPS accuracy, distance and lateness checks, geofence radius, QR checkpoints, missed windows, dashboard, map. **Gap:** patrol check-ins have no photo or free-text observation fields (incident reporting is separate).                                                                                                                      | earlier sessions + CI                                              |
| 3. Guard, PIN and phone onboarding                        | **Already simpler than the brief assumed.** There is no SMS verification step: a phone activates once with a code, a guard signs in with guard number + PIN (hashed, rate-limited, session expiry, admin reset). I kept the guard number: a PIN alone is not unique across guards and would make sign-in ambiguous on shared phones. Steps are in `ADMIN_ONBOARDING.md`; I did not time them. | CI + device (yours)                                                |
| 4. Vehicle movement register                              | **Built.** Arrival, departure, returning trucks linked to history, readings and derived time/mileage/fuel change, flags, immutable audit trail, dashboard with search and filters, guard app screens. **Gap:** supporting photographs.                                                                                                                                                        | integration, browser, CI (Android compile + unit); not on a device |
| 5. Integration with the stock system                      | **Built on the existing architecture.** Vehicle and incident events use a new durable queue; stock decisions keep `gate.decision.v1` and now also carry `inventoryEvents` naming `inventory.stock_received` / `stock_dispatched` / `transaction_approved` / `transaction_rejected`. I did not rename them into separate event types, to avoid changing a contract already built and tested.   | integration                                                        |
| 6. API handbook                                           | **Built:** `API_HANDBOOK.md`, `API_HANDBOOK.pdf`, `openapi/integration-v1.yaml` (3.1). The spec is checked against the real routes by a test, the examples are real payloads, and the Node.js receiver is run against real events in CI.                                                                                                                                                      | unit + integration                                                 |
| 7. UI                                                     | **Vehicle and Integrations pages, dashboard APK card built to the existing design system**, mobile-width checked. I did **not** redesign the whole portal or the whole app; that was neither necessary for the functions above nor safe to do blind. Warehouse-manager role: not added (roles remain Super admin, Admin, Supervisor).                                                         | browser                                                            |
| 8. Multi-tenancy                                          | **Not done.** The data model has no security-company/tenant level (`Client` means a customer being guarded). Retrofitting isolation across every table and query is a separate project; doing it partially would create false confidence. New vehicle data is scoped by site, and supervisors only see their assigned sites, so it can take a tenant column later.                            | none                                                               |
| 9. Testing                                                | Automated: 218 unit tests, 18 vehicle and 43 gate integration groups, OpenAPI contract and handbook drift checks, Android unit tests and compile in CI. Not done: real-device vehicle test, tenant isolation (no tenants), load testing.                                                                                                                                                      | see above                                                          |
| 10. Deployment                                            | Migrations are additive (`20261130090000_vehicle_movement`). I cannot deploy or migrate your production database. A fresh signed APK must be built by you (`npm run android:release` or the Release APK workflow) and committed under `artifacts/android/` so the dashboard can serve it.                                                                                                     | blocked on you                                                     |

## What was built

- **Vehicle visits** (`VehicleVisit`, append-only `VehicleEvent`): reference numbers, plate matching that ignores case and
  spacing, one open visit per truck per site, return linking, idempotent commands (a phone can resend), server receive
  time stored beside the phone's time, and flags `ODOMETER_DECREASED`, `ODOMETER_BELOW_LAST_DEPARTURE`,
  `FUEL_INCREASED_ON_SITE`, `LATE_UPLOAD` plus a computed _missing departure_ after 24 hours.
- **Durable event queue** (`IntegrationEvent`): written in the same transaction as the record, sent in order per record,
  signed, retried with backoff, parked after repeated failure with an administrator alert, manual retry, and signing
  secret rotation (`GATE_OUTBOUND_SIGNING_SECRET_PREVIOUS`). A failing receiver never blocks a guard.
- **Reconciliation API** for the other system: `GET /api/integration/v1/vehicle-visits[/{reference}]`.
- **Incident events** (`security.incident_recorded`) from every route that creates an incident.
- **Portal:** Vehicle movement (list, filters, exceptions, detail timeline, supervisor notes), Integrations (status, test,
  delivery log, retry), Android app download card on the Dashboard, sidebar entries.
- **Guard app:** Vehicle movement (inside now, plate search, incoming form, departure form, returning truck prefill),
  offline ledger and sync shared with gate checks; result screen never claims more than the phone knows.
- **Fixes found along the way:** a hydration error from browser-locale date formatting on the gate pages already on
  `main`; stock decision webhooks leaked internal ids (guard, shift, checkpoint); gate events now share one envelope.
- **Tooling:** `scripts/create-user.ts`, `npm run docs:handbook`, `npm run test:vehicle-integration`.

## Decisions

- Events are configured by environment variable, not by a database form. A signing secret stored in the database would
  need its own encryption key; environment variables are the standard secure place on Vercel. The Integrations page
  shows status and problems without ever showing a secret.
- Vehicle events queue even before the inventory system is connected, so a later connection receives the full audit
  history in order. They are small; if you would rather start fresh at connection time, say so.
- Odometer and fuel inconsistencies are recorded and flagged, not rejected: refusing to record a truck because a gauge
  was misread would lose the audit trail it exists to keep.

## Not done, and why

- Real-phone test of the vehicle screens, and the different-network production test (needs a device and a deployment).
- Supporting photographs for vehicles and patrol check-ins (needs a storage decision, for example Supabase Storage).
- Multi-tenancy; a warehouse-manager role; whole-app visual redesign.
- Running migrations on production, and the production APK build (yours to do: keys and credentials).
