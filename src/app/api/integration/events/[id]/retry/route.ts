import { guarded, json, error } from "@/lib/api";
import { retryIntegrationEvent } from "@/lib/integration/outbox";

export const POST = guarded("ADMIN", async (_req, ctx) => {
  const { id } = await ctx.params;
  return (await retryIntegrationEvent(id)) ? json({ ok: true }) : error("Nothing to retry", 409);
});
