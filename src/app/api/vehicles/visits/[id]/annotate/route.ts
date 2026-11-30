import { z } from "zod";
import { guarded, json } from "@/lib/api";
import { annotateVisit } from "@/lib/vehicles/service";

export const POST = guarded("SUPERVISOR", async (req, ctx, user) => {
  const { id } = await ctx.params;
  const d = z
    .object({
      note: z.string().trim().min(1).max(1000),
      driverName: z.string().trim().max(120).optional(),
      transportCompany: z.string().trim().max(120).optional(),
      destination: z.string().trim().max(120).optional(),
    })
    .parse(await req.json());
  await annotateVisit(user, id, d);
  return json({ ok: true });
});
