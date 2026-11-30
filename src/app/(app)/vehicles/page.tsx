import Link from "next/link";
import { requireUser } from "@/lib/auth/rbac";
import { vehicleDashboard } from "@/lib/vehicles/service";
import { FLAG_LABEL, FUEL_LABEL, type Fuel } from "@/lib/vehicles/rules";
import { PageHeader, Segments, SummaryTiles } from "@/components/ui/page";
import { Card } from "@/components/ui/card";
import { Table, THead, TBody, Empty } from "@/components/ui/table";
import { Status } from "@/components/ui/status";
import { Select } from "@/components/ui/form";
import { Rows, CardRow } from "@/components/ui/rows";
import { fmtShort, fmtDuration } from "@/lib/time";

export const metadata = { title: "Vehicle movement" };

const fuel = (f: string | null | undefined) => (f ? FUEL_LABEL[f as Fuel] : "—");

export default async function VehiclesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const view = sp.v ?? "inside";
  const day = (s?: string, end = false) => {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
    return new Date(`${s}T${end ? "23:59:59" : "00:00:00"}Z`);
  };
  const data = await vehicleDashboard(user, {
    q: sp.q,
    locationId: sp.locationId,
    status: view === "inside" ? "INSIDE" : view === "departed" ? "DEPARTED" : "",
    exceptionsOnly: view === "exceptions",
    from: day(sp.from),
    to: day(sp.to, true),
  });
  const keep = new URLSearchParams(
    Object.entries(sp).filter(([k, v]) => v && ["q", "locationId", "from", "to"].includes(k)) as [
      string,
      string,
    ][],
  ).toString();
  const href = (v: string) => `/vehicles?v=${v}${keep ? `&${keep}` : ""}`;
  return (
    <div>
      <PageHeader
        title="Vehicle movement"
        description="Every truck in and out of the warehouse, with fuel and mileage readings. Records are never overwritten: each arrival, departure and return stays in the audit trail."
      />
      <SummaryTiles
        items={[
          {
            label: "Inside now",
            value: data.counts.inside,
            tone: data.counts.inside ? "warn" : "neutral",
          },
          { label: "Departed", value: data.counts.departed },
          { label: "Returning trucks", value: data.counts.returns },
          {
            label: "Exceptions",
            value: data.counts.exceptions,
            tone: data.counts.exceptions ? "critical" : "ok",
          },
        ]}
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segments
          items={[
            { href: href("inside"), label: "Inside now", active: view === "inside" },
            { href: href("departed"), label: "Departed", active: view === "departed" },
            {
              href: href("exceptions"),
              label: "Exceptions",
              active: view === "exceptions",
              tone: "critical",
            },
            { href: href("all"), label: "All", active: view === "all" },
          ]}
        />
        <form className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="v" value={view} />
          <input
            name="q"
            defaultValue={sp.q ?? ""}
            placeholder="Plate, driver, company or reference"
            aria-label="Search vehicles"
            className="h-9 w-full rounded-[8px] border border-line bg-surface px-3 text-[13px] sm:w-80"
          />
          <Select name="locationId" defaultValue={sp.locationId ?? ""} className="w-full sm:w-48">
            <option value="">All warehouses</option>
            {data.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <input
            type="date"
            name="from"
            defaultValue={sp.from ?? ""}
            aria-label="From date"
            className="h-9 rounded-[8px] border border-line bg-surface px-2 text-[13px]"
          />
          <input
            type="date"
            name="to"
            defaultValue={sp.to ?? ""}
            aria-label="To date"
            className="h-9 rounded-[8px] border border-line bg-surface px-2 text-[13px]"
          />
          <button className="h-9 rounded-[8px] border border-line bg-surface px-3 text-[13px] font-medium hover:bg-surface-2">
            Filter
          </button>
        </form>
      </div>
      <Card>
        <Rows
          cards={
            data.rows.length === 0 ? (
              <Empty title="No vehicles match" />
            ) : (
              data.rows.map((r) => (
                <CardRow
                  key={r.id}
                  href={`/vehicles/${r.reference}`}
                  tone={r.flags.length ? "critical" : undefined}
                  title={`${r.truckRegistration} · ${r.reference}`}
                  subtitle={`${r.driverName}${r.transportCompany ? ` · ${r.transportCompany}` : ""}`}
                  right={
                    <Status tone={r.status === "INSIDE" ? "warn" : "ok"}>
                      {r.status === "INSIDE" ? "inside" : "departed"}
                    </Status>
                  }
                  meta={[
                    { label: "Arrived", value: fmtShort(r.arrivedAt) },
                    {
                      label: "Fuel",
                      value: `${fuel(r.arrival?.fuel)} → ${fuel(r.departure?.fuel)}`,
                    },
                    {
                      label: "Odometer",
                      value: `${r.arrival?.odometerKm ?? "—"} → ${r.departure?.odometerKm ?? "—"}`,
                    },
                    { label: "Warehouse", value: r.site },
                  ]}
                />
              ))
            )
          }
          table={
            <Table>
              <THead>
                <tr>
                  <th>Truck</th>
                  <th>Driver</th>
                  <th>Warehouse</th>
                  <th>Arrived</th>
                  <th>Time on site</th>
                  <th>Fuel in → out</th>
                  <th>Odometer in → out</th>
                  <th>Status</th>
                </tr>
              </THead>
              <TBody>
                {data.rows.length === 0 && <Empty colSpan={8} title="No vehicles match" />}
                {data.rows.map((r) => (
                  <tr key={r.id} className={r.flags.length ? "bg-critical-soft/40" : ""}>
                    <td>
                      <Link
                        href={`/vehicles/${r.reference}`}
                        className="font-medium hover:underline"
                      >
                        {r.truckRegistration}
                      </Link>
                      <div className="text-[12px] text-ink-2">
                        {r.reference}
                        {r.isReturn ? " · returning" : ""}
                      </div>
                    </td>
                    <td>
                      {r.driverName}
                      <div className="text-[12px] text-ink-2">{r.transportCompany ?? ""}</div>
                    </td>
                    <td>{r.site}</td>
                    <td>{fmtShort(r.arrivedAt)}</td>
                    <td>
                      {r.derived.minutesOnSite !== null
                        ? fmtDuration(r.derived.minutesOnSite)
                        : "—"}
                    </td>
                    <td>
                      {fuel(r.arrival?.fuel)} → {fuel(r.departure?.fuel)}
                    </td>
                    <td>
                      {r.arrival?.odometerKm ?? "—"} → {r.departure?.odometerKm ?? "—"}
                      {r.derived.odometerDeltaKm !== null && (
                        <div className="text-[12px] text-ink-2">{r.derived.odometerDeltaKm} km</div>
                      )}
                    </td>
                    <td>
                      <Status tone={r.status === "INSIDE" ? "warn" : "ok"}>
                        {r.status === "INSIDE" ? "inside" : "departed"}
                      </Status>
                      {r.flags.map((f) => (
                        <div key={f} className="mt-1 text-[12px] text-critical">
                          {FLAG_LABEL[f as keyof typeof FLAG_LABEL] ?? f}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </TBody>
            </Table>
          }
        />
      </Card>
    </div>
  );
}
