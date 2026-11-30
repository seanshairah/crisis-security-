import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/rbac";
import { visitDetail } from "@/lib/vehicles/service";
import {
  FLAG_LABEL,
  FUEL_LABEL,
  isMissingDeparture,
  visitDerived,
  type Fuel,
} from "@/lib/vehicles/rules";
import { PageHeader } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Status } from "@/components/ui/status";
import { fmtDateTime, fmtDuration } from "@/lib/time";
import { VehicleAnnotate } from "@/components/vehicle-annotate";

export const metadata = { title: "Vehicle record" };
const KIND = { ARRIVAL: "Arrived", DEPARTURE: "Departed", UPDATE: "Supervisor note" } as const;

export default async function VehicleDetailPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  const user = await requireUser();
  const { reference } = await params;
  const d = await visitDetail(user, reference).catch(() => null);
  if (!d) notFound();
  const v = d.visit;
  const a = v.events.find((e) => e.kind === "ARRIVAL");
  const dep = v.events.find((e) => e.kind === "DEPARTURE");
  const derived = visitDerived({
    arrivedAt: v.arrivedAt,
    departedAt: v.departedAt,
    arrivalOdometerKm: a?.odometerKm ?? null,
    departureOdometerKm: dep?.odometerKm ?? null,
    arrivalFuel: (a?.fuel as Fuel) ?? null,
    departureFuel: (dep?.fuel as Fuel) ?? null,
  });
  const who = (actor: string) => {
    if (actor.startsWith("user:")) return "Supervisor";
    const g = d.guards.find((x) => `guard:${x.id}` === actor);
    return g ? `${g.firstName} ${g.lastName} (${g.guardNo})` : "Guard";
  };
  const missing = isMissingDeparture(v.status, v.arrivedAt);
  return (
    <div className="space-y-4">
      <PageHeader
        title={`${v.truckRegistration} · ${v.reference}`}
        description={`${v.location.name} · ${v.driverName}${v.transportCompany ? ` · ${v.transportCompany}` : ""}`}
        actions={
          <Status tone={v.status === "INSIDE" ? "warn" : "ok"}>
            {v.status === "INSIDE" ? "inside now" : "departed"}
          </Status>
        }
      />
      {missing && (
        <p
          role="alert"
          className="rounded-[12px] border border-critical/30 bg-critical-soft px-4 py-3 text-[13.5px] text-critical"
        >
          {FLAG_LABEL.MISSING_DEPARTURE}: this truck has been inside for more than 24 hours.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          [
            "Time on site",
            derived.minutesOnSite !== null ? fmtDuration(derived.minutesOnSite) : "Still inside",
          ],
          [
            "Distance on the odometer",
            derived.odometerDeltaKm !== null ? `${derived.odometerDeltaKm} km` : "—",
          ],
          [
            "Fuel change",
            derived.fuelLevelChange === null
              ? "—"
              : derived.fuelLevelChange === 0
                ? "Unchanged"
                : `${derived.fuelLevelChange > 0 ? "+" : ""}${derived.fuelLevelChange} step${Math.abs(derived.fuelLevelChange) === 1 ? "" : "s"}`,
          ],
        ].map(([k, val]) => (
          <div key={k} className="rounded-[20px] border border-line bg-surface-2 px-4 py-3.5">
            <p className="text-[12.5px] text-ink-2">{k}</p>
            <p className="text-[22px] font-medium">{val}</p>
          </div>
        ))}
      </div>
      <Card>
        <CardHeader title="Visit history" />
        <CardBody>
          <dl className="grid gap-x-6 gap-y-2 text-[14px] sm:grid-cols-2">
            <div>
              <dt className="text-ink-2">Purpose</dt>
              <dd>{v.purpose}</dd>
            </div>
            <div>
              <dt className="text-ink-2">Destination</dt>
              <dd>{v.destination ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-ink-2">Trailer</dt>
              <dd>{v.trailerRegistration ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-ink-2">Driver ID / licence</dt>
              <dd>{v.driverIdNumber ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-ink-2">Previous visit</dt>
              <dd>
                {d.previous ? (
                  <Link className="underline" href={`/vehicles/${d.previous}`}>
                    {d.previous}
                  </Link>
                ) : (
                  "First recorded visit"
                )}
              </dd>
            </div>
            <div>
              <dt className="text-ink-2">Next visit</dt>
              <dd>
                {d.next ? (
                  <Link className="underline" href={`/vehicles/${d.next}`}>
                    {d.next}
                  </Link>
                ) : (
                  "None yet"
                )}
              </dd>
            </div>
          </dl>
          <ol className="mt-5 space-y-4 border-l border-line pl-4">
            {v.events.map((e) => (
              <li key={e.id}>
                <p className="text-[14px] font-medium">
                  {KIND[e.kind]} · {fmtDateTime(e.occurredAt)}
                </p>
                <p className="text-[13px] text-ink-2">
                  {e.kind !== "UPDATE" &&
                    `Fuel ${e.fuel ? FUEL_LABEL[e.fuel as Fuel] : "—"} · Odometer ${e.odometerKm ?? "—"} km · `}
                  recorded by {who(e.actor)}
                  {e.receivedAt.getTime() - e.occurredAt.getTime() > 60_000 && e.kind !== "UPDATE"
                    ? ` · reached the server ${fmtDateTime(e.receivedAt)}`
                    : ""}
                </p>
                {e.kind === "DEPARTURE" && (
                  <p className="text-[13px] text-ink-2">
                    Driver confirmed: {e.driverConfirmed ? "yes" : "no"}
                    {e.cargoReference ? ` · Cargo ${e.cargoReference}` : ""}
                    {e.destination ? ` · To ${e.destination}` : ""}
                  </p>
                )}
                {e.note && <p className="whitespace-pre-line text-[13.5px]">{e.note}</p>}
                {(e.flags as string[]).map((f) => (
                  <p key={f} className="text-[13px] text-critical">
                    {FLAG_LABEL[f as keyof typeof FLAG_LABEL] ?? f}
                  </p>
                ))}
              </li>
            ))}
          </ol>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Sent to the external system" />
        <CardBody>
          {d.deliveries.length === 0 ? (
            <p className="text-[13.5px] text-ink-2">No events queued.</p>
          ) : (
            <ul className="space-y-1 text-[13.5px]">
              {d.deliveries.map((x) => (
                <li key={x.id}>
                  #{x.sequence} {x.type} ·{" "}
                  {x.deadAt ? (
                    <span className="text-critical">needs attention</span>
                  ) : x.status === "SENT" ? (
                    "delivered"
                  ) : x.status === "FAILED" ? (
                    "retrying"
                  ) : (
                    "waiting to send"
                  )}
                  {x.lastError ? ` · ${x.lastError}` : ""}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Add a note or correct details" />
        <CardBody>
          <VehicleAnnotate
            id={v.id}
            driverName={v.driverName}
            transportCompany={v.transportCompany ?? ""}
            destination={v.destination ?? ""}
          />
        </CardBody>
      </Card>
    </div>
  );
}
