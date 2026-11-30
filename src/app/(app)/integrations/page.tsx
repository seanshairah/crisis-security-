import Link from "next/link";
import { requireUser } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { integrationStatus } from "@/lib/gate/status";
import { GateConnection } from "@/components/gate-connection";
import { PageHeader, Segments } from "@/components/ui/page";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, THead, TBody, Empty } from "@/components/ui/table";
import { Status } from "@/components/ui/status";
import { fmtShort } from "@/lib/time";
import { IntegrationRetry } from "@/components/integration-retry";

export const metadata = { title: "Webhooks and integrations" };

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requireUser("ADMIN");
  const sp = await searchParams;
  const f = sp.f ?? "all";
  const [status, events, gateDead] = await Promise.all([
    integrationStatus(),
    db.integrationEvent.findMany({
      where:
        f === "attention"
          ? { deadAt: { not: null } }
          : f === "waiting"
            ? { status: { in: ["PENDING", "FAILED", "SENDING"] } }
            : {},
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { attemptsLog: { orderBy: { createdAt: "desc" }, take: 1 } },
    }),
    db.gateDelivery.count({ where: { deadAt: { not: null } } }),
  ]);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Webhooks and integrations"
        description="Audit events sent to the external inventory system. Nothing is lost while it is unreachable: events wait here and are retried, in order."
      />
      <GateConnection status={JSON.parse(JSON.stringify(status))} />
      {gateDead > 0 && (
        <p
          role="alert"
          className="rounded-[12px] border border-critical/30 bg-critical-soft px-4 py-3 text-[13.5px] text-critical"
        >
          {gateDead} stock decision{gateDead === 1 ? "" : "s"} could not be delivered. Open{" "}
          <Link className="underline" href="/gate-inventory">
            Gate Inventory
          </Link>{" "}
          to retry them.
        </p>
      )}
      <Segments
        items={[
          { href: "/integrations", label: "All events", active: f === "all" },
          {
            href: "/integrations?f=waiting",
            label: "Waiting or retrying",
            active: f === "waiting",
            tone: "warn",
          },
          {
            href: "/integrations?f=attention",
            label: "Needs attention",
            active: f === "attention",
            tone: "critical",
          },
        ]}
      />
      <Card>
        <CardHeader title="Vehicle and incident events" />
        <CardBody className="overflow-x-auto p-0">
          <Table>
            <THead>
              <tr>
                <th>Event</th>
                <th>Record</th>
                <th>Created</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>Last problem</th>
                <th />
              </tr>
            </THead>
            <TBody>
              {events.length === 0 && <Empty colSpan={7} title="No events yet" />}
              {events.map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.type}
                    <div className="text-[12px] text-ink-2">
                      #{e.sequence} · {e.id}
                    </div>
                  </td>
                  <td>
                    {(e.payload as { visit?: { reference?: string } }).visit?.reference ??
                      e.aggregateId}
                  </td>
                  <td>{fmtShort(e.createdAt)}</td>
                  <td>
                    <Status tone={e.deadAt ? "critical" : e.status === "SENT" ? "ok" : "warn"}>
                      {e.deadAt
                        ? "needs attention"
                        : e.status === "SENT"
                          ? "delivered"
                          : e.status === "FAILED"
                            ? "retrying"
                            : "waiting"}
                    </Status>
                  </td>
                  <td>{e.attempts}</td>
                  <td className="max-w-[260px] text-[12.5px] text-ink-2">
                    {e.lastError ?? ""}
                    {e.attemptsLog[0]?.httpStatus ? ` (HTTP ${e.attemptsLog[0].httpStatus})` : ""}
                  </td>
                  <td>{e.status !== "SENT" && <IntegrationRetry id={e.id} />}</td>
                </tr>
              ))}
            </TBody>
          </Table>
        </CardBody>
      </Card>
    </div>
  );
}
