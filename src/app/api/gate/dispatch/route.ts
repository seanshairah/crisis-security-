import { guarded, json } from "@/lib/api";
import { deliverGateDecisions } from "@/lib/gate/delivery";
import { deliverIntegrationEvents } from "@/lib/integration/outbox";
export const POST = guarded("ADMIN", async () => {
  const gate = await deliverGateDecisions(5);
  const events = await deliverIntegrationEvents(5);
  return json({
    checked: gate.checked + events.checked,
    sent: gate.sent + events.sent,
    configured: gate.configured,
  });
});
export const maxDuration = 60;
