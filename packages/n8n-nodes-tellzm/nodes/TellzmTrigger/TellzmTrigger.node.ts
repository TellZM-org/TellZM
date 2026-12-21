// AxonTrigger node. Registers itself as a webhook subscriber on workflow
// activate, receives deliveries via n8n's webhook endpoint, verifies HMAC,
// and emits one n8n execution per delivery.

import type {
  IHookFunctions,
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
  IWebhookResponseData,
  IDataObject,
} from "n8n-workflow";
import { NodeOperationError } from "n8n-workflow";
import { KNOWN_TRIGGER_EVENT_TYPES } from "./eventTypes.js";
import { verifySignature } from "./helpers/signatureVerify.js";
import { NO_REDIRECT, requestUrl } from "../Tellzm/helpers/tellzmUrls.js";

export class TellzmTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: "TellZM Trigger",
    name: "tellzmTrigger",
    icon: "file:axon.svg",
    group: ["trigger"],
    version: 1,
    description: "Fire workflows on TellZM events (tasks, forms, processes, …).",
    defaults: { name: "Tellzm Trigger" },
    inputs: [],
    outputs: ["main"],
    credentials: [{ name: "tellzmOAuth2Api", required: true }],
    webhooks: [
      {
        name: "default",
        httpMethod: "POST",
        responseMode: "onReceived",
        path: "axon",
      },
    ],
    properties: [
      {
        displayName: "Event",
        name: "eventType",
        type: "options",
        default: "task.created",
        required: true,
        description: "Which Axon event to subscribe to",
        options: KNOWN_TRIGGER_EVENT_TYPES.map((e) => ({ name: e, value: e })),
      },
      {
        displayName: "Filters (JSON)",
        name: "filtersJson",
        type: "json",
        default: "",
        description:
          'Optional filter tree. JSON with shape: { combinator: "AND" | "OR", conditions: [...] } or a single leaf { field, op, value }. Leave blank to deliver every event of this type. See https://tellzm.com/docs/n8n/filters for syntax + operator reference.',
      },
    ],
  };

  webhookMethods = {
    default: {
      async create(this: IHookFunctions): Promise<boolean> {
        const webhookUrl = this.getNodeWebhookUrl("default") as string;
        const eventType = this.getNodeParameter("eventType") as string;
        const filtersRaw = this.getNodeParameter("filtersJson", "") as string;

        let filters: unknown = null;
        const trimmed = (filtersRaw ?? "").trim();
        if (trimmed) {
          try {
            filters = JSON.parse(trimmed);
          } catch {
            throw new NodeOperationError(this.getNode(), `Filters must be valid JSON. Got: ${trimmed.slice(0, 80)}`);
          }
        }

        const credential = await this.getCredentials("tellzmOAuth2Api");
        const base = process.env["TELLZM_API_BASE"];
        const res = (await this.helpers.requestOAuth2.call(this, "tellzmOAuth2Api", {
          method: "POST",
          url: requestUrl(credential, "/webhook-subscriptions", base),
          ...NO_REDIRECT,
          headers: { "content-type": "application/json" },
          body: { url: webhookUrl, eventType, filters },
          json: true,
        })) as { data?: { endpointId: string; secret: string } } | { endpointId: string; secret: string };

        const dto = "data" in res ? res.data! : (res as { endpointId: string; secret: string });

        const wd = this.getWorkflowStaticData("node");
        wd.endpointId = dto.endpointId;
        wd.secret = dto.secret;
        return true;
      },

      async delete(this: IHookFunctions): Promise<boolean> {
        const wd = this.getWorkflowStaticData("node");
        const endpointId = wd.endpointId as string | undefined;
        if (!endpointId) return true;

        const credential = await this.getCredentials("tellzmOAuth2Api");
        const base = process.env["TELLZM_API_BASE"];
        try {
          await this.helpers.requestOAuth2.call(this, "tellzmOAuth2Api", {
            method: "DELETE",
            url: requestUrl(credential, `/webhook-subscriptions/${endpointId}`, base),
            ...NO_REDIRECT,
            json: true,
          });
        } catch {
          // Endpoint may already be gone server-side; that's fine.
        }
        wd.endpointId = undefined;
        wd.secret = undefined;
        return true;
      },

      async checkExists(this: IHookFunctions): Promise<boolean> {
        const wd = this.getWorkflowStaticData("node");
        return Boolean(wd.endpointId);
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const req = this.getRequestObject();
    const headers = req.headers as Record<string, string | string[] | undefined>;
    const sig = headers["x-axon-signature"];
    if (typeof sig !== "string") {
      // No signature header — reject.
      return { workflowData: [[{ json: { error: "missing signature" } }]] };
    }

    const wd = this.getWorkflowStaticData("node");
    const secret = wd.secret as string | undefined;
    if (!secret) {
      return { workflowData: [[{ json: { error: "no stored secret" } }]] };
    }

    const body = req.body as IDataObject;
    const rawBody = JSON.stringify(body);
    if (!verifySignature(secret, rawBody, sig)) {
      return { workflowData: [[{ json: { error: "invalid signature" } }]] };
    }

    return {
      workflowData: [[{ json: body }]],
    };
  }
}
