# Administrator onboarding

How an administrator takes a new guard and phone live, and uses the vehicle register. No developer is needed.

## Before you start (once)

1. Sign in to the portal. A **Super admin** creates other logins under **Users → Add user** (password of at least
   12 characters; ask people to change it after their first sign-in). If nobody can sign in yet, a developer runs
   `CREATE_USER_PASSWORD='…' npx tsx scripts/create-user.ts <email> "<name>" ADMIN` against the production database.
2. Open the **Dashboard**. Managers see the **Android app** card: it shows the published version and a **Download APK**
   button. Until a signed release is published it says so (see `APK_DISTRIBUTION.md` and `GO_LIVE.md`).

## Guard and phone, step by step

Use **Guided setup**. Every step has its own page; nothing needs SMS.

1. **Site and gates.** Add the site, pick its position on the map, add each gate or checkpoint (name, position, allowed
   radius). Download the QR sign for each checkpoint and print it. Turn on patrols and choose the timing.
2. **Guard.** Add the guard (name, guard number, phone number if they have one) and set their **PIN** (6–12 digits). PINs are
   stored hashed. Give the guard their number and PIN privately. To reset a PIN, set a new one on the same screen; the
   old PIN stops working immediately.
3. **Phone.** **Devices → Register device**: give the phone a descriptive name, then copy the **activation code**.
4. **Install.** Open the portal on the phone, **Dashboard → Download APK**, install it (Android asks once to allow
   installs from the browser), open the app, enter the activation code. The phone appears on **Devices**.
5. **Shift.** Schedule the guard's shift at the site. The guard opens the app, enters their guard number and PIN, and
   their shift, checkpoints and tools load.

Reassigning a phone, deactivating it, or revoking its session is done on **Devices**; the phone's last sync, app
version and connection state are listed there. A lost phone: deactivate it, and every session on it ends.

## Warehouse vehicle register

Guards: **Patrol → Vehicle movement** (also reachable from the guard's main screen).

- **Incoming truck:** _Record incoming vehicle_. Required: truck registration, driver's name, purpose, fuel level, odometer.
  The time is captured automatically. Everything else is optional. _Save arrival_ gives a reference such as
  `VM-20261130-ABCDE`.
- **Departure:** tap the truck under _Inside now_, enter fuel and odometer, ask the driver to confirm, _Save departure_.
  The phone shows the arrival readings so a mistyped odometer is caught. Inconsistent readings are still saved and
  marked for a supervisor.
- **Returning truck:** search by registration. A truck that left earlier shows _tap to record its return_: its details are
  pre-filled and the new visit is linked to the old one.
- **No signal:** the record is saved on the phone, shown as _Saved on this phone_, and sent automatically. The guard
  must not record it again.

Supervisors and admins: **Vehicle movement** in the portal shows trucks inside now, departed, returning, and
**Exceptions** (readings that don't add up, uploads that arrived late, trucks inside more than 24 hours). Open a
record for its full timeline and to add a note or correct the driver, company or destination. The original readings are
never changed.

## Sending records to the inventory system

**Integrations** (admins) shows whether the connection is set up, how many events are waiting, retrying or need
attention, and every vehicle and incident event with its delivery history. **Send test** checks the link without
creating data. A failed event can be retried there; stock decisions are retried from **Gate Inventory**. Nothing is
lost while the other system is down: events wait and are sent in order. The developer of the other system needs
`API_HANDBOOK.md` (or the PDF) and `openapi/integration-v1.yaml`.
