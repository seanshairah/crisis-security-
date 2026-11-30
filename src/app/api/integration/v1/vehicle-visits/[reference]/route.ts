import { json, error } from "@/lib/api";
import { publicFailure } from "@/lib/security/api-errors";
import { authenticateInbound } from "@/lib/gate/inbound-auth";
import { externalVisit } from "@/lib/vehicles/external";

export async function GET(req: Request, ctx: { params: Promise<{ reference: string }> }) {
  try {
    const { sites } = await authenticateInbound(req);
    const { reference } = await ctx.params;
    return json(await externalVisit(sites, reference));
  } catch (e) {
    const f = publicFailure(e);
    return error(f.message, f.status);
  }
}
