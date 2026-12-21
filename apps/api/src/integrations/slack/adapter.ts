import type {
  IntegrationAdapter,
  ExternalRecord,
  FetchConfig,
  Credentials,
  NormalizedEvent,
} from "../base/adapter.js";
import { registerAdapter } from "../base/adapter.js";

type SlackBlock = {
  type: string;
  text?: { type: string; text: string; emoji?: boolean };
  elements?: Array<{ type: string; text: string }>;
  fields?: Array<{ type: string; text: string }>;
};

const SLACK_API_BASE = "https://slack.com/api";

const slackAdapter: IntegrationAdapter = {
  provider: "SLACK",

  getAuthUrl(callbackUrl: string): string | null {
    const clientId = process.env["SLACK_CLIENT_ID"];
    if (!clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      scope: "chat:write,channels:read",
    });
    return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
  },

  async fetchRecords(): Promise<ExternalRecord[]> {
    // Slack adapter is push-only
    return [];
  },

  async pushRecord(
    record: Record<string, unknown>,
    config: Record<string, unknown>,
    credentials: Credentials,
  ): Promise<ExternalRecord> {
    const token = credentials["accessToken"] as string | undefined;
    if (!token) {
      throw new Error("Slack adapter requires accessToken in credentials");
    }

    const channel = (config["channel"] ?? record["channel"]) as string | undefined;
    if (!channel) {
      throw new Error("Slack adapter requires a channel in config or record");
    }

    const text = (record["text"] ?? record["message"] ?? "") as string;
    const title = (record["title"] ?? "") as string;
    const url = (record["url"] ?? "") as string;
    const priority = (record["priority"] ?? "") as string;
    const status = (record["status"] ?? "") as string;

    // Build Block Kit blocks
    const blocks: SlackBlock[] = [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: title || "TellZM Notification",
          emoji: true,
        },
      },
    ];

    if (text) {
      blocks.push({
        type: "section",
        text: { type: "mrkdwn", text },
      });
    }

    const contextFields: Array<{ type: string; text: string }> = [];
    if (priority) {
      contextFields.push({ type: "mrkdwn", text: `*Priority:* ${priority}` });
    }
    if (status) {
      contextFields.push({ type: "mrkdwn", text: `*Status:* ${status}` });
    }
    if (url) {
      contextFields.push({ type: "mrkdwn", text: `<${url}|View in TellZM>` });
    }

    if (contextFields.length > 0) {
      blocks.push({
        type: "section",
        fields: contextFields,
      });
    }

    const body = {
      channel,
      text: title || text || "TellZM Notification",
      blocks,
    };

    const response = await fetch(`${SLACK_API_BASE}/chat.postMessage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(
        `Slack API request failed: ${response.status} ${response.statusText}`,
      );
    }

    const result = (await response.json()) as {
      ok: boolean;
      ts?: string;
      channel?: string;
      error?: string;
    };

    if (!result.ok) {
      throw new Error(`Slack API error: ${result.error ?? "unknown"}`);
    }

    return {
      id: result.ts ?? "unknown",
      entity: "slack.message",
      fields: {
        channel: result.channel ?? channel,
        timestamp: result.ts,
        text,
      },
      rawPayload: result,
    };
  },

  parseWebhookEvent(payload: unknown): NormalizedEvent {
    if (typeof payload !== "object" || payload === null) return null;
    const obj = payload as Record<string, unknown>;
    return {
      type: "slack.event",
      externalId: String(obj["event_id"] ?? ""),
      fields: obj,
    };
  },
};

registerAdapter(slackAdapter);

export { slackAdapter };
