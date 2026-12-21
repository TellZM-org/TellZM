import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { IdSchema, surface } from "./common.js";

// The incoming-webhook trigger (contracts/catalogue.md "Other triggers"). Item: webhook.
//
// The filter is the endpoint. The publisher sets `item.id` to the endpoint's id,
// so the match compares that id and nothing else.

export const webhookReceived = defineTrigger({
  type: "webhook.received",
  label: "Incoming webhook",
  category: "webhook",
  itemKind: "webhook",
  configSchema: z.object({ endpointId: IdSchema }),
  configFields: [configField("endpointId", "Endpoint", "inboundEndpoint", true)],
  // `*` covers every key under the prefix, so a template can use any body or header key.
  ...surface([
    { path: "webhook.body.*", label: "Body value", kind: "text" },
    { path: "webhook.headers.*", label: "Header value", kind: "text" },
  ]),
  matches: (config, event) => event.item.id === config.endpointId,
  describe: () => "When an incoming webhook arrives at the chosen endpoint",
  firesFrom: ["webhook-processor.worker (inbound route, after the signature check)"],
});
