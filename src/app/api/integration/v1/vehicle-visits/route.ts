import { json, error } from "@/lib/api";
import { publicFailure } from "@/lib/security/api-errors";
import { authenticateInbound } from "@/lib/gate/inbound-auth";
import { externalVisits } from "@/lib/vehicles/external";

/** Reconciliation for the external system: the same facts the webhooks carry, fetched on demand. */
export async function GET(req: Request) {
  try {
    const { sites } = await authenticateInbound(req);
    const u = new URL(req.url);
    return json(
      await externalVisits(sites, {
        updatedAfter: u.searchParams.get("updatedAfter") ?? undefined,
        cursor: u.searchParams.get("cursor") ?? undefined,
        status: u.searchParams.get("status") ?? undefined,
        limit: Number(u.searchParams.get("limit") ?? 50) || 50,
      }),
    );
  } catch (e) {
    const f = publicFailure(e);
    return error(f.message, f.status);
  }
}
