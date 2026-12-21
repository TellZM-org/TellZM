import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { IdSchema } from "../triggers/common.js";
import { LongTemplateSchema } from "./common.js";

// Outbound webhooks (contracts/catalogue.md "Other actions"). The payload is a JSON
// template: placeholders are escaped for a JSON string at render time.

export const webhookDeliver = defineAction({
  type: "webhook.deliver",
  label: "Send to webhook",
  category: "webhook",
  configSchema: z.object({
    endpointId: IdSchema,
    payload: LongTemplateSchema.optional(),
  }),
  configFields: [
    configField("endpointId", "Outbound webhook", "outboundEndpoint", true),
    { ...configField("payload", "Payload (JSON template)", "longTemplateText", false), escape: "json" },
  ],
  outsideEffect: true,
  describe: () => "Send the item to a chosen outbound webhook",
});
