// MCP JSON-RPC helper. The Tellzm REST routes (/projects, /tasks, etc.) are
// Clerk-authenticated and reject the OAuth Bearer token. So action handlers
// must speak the MCP JSON-RPC protocol against /mcp instead — that's the one
// surface that accepts Bearer auth, enforces scopes, and applies the
// connection's workspace policy.
//
// mcpCall(this, "list_tasks", { workspaceSlug: "acme", ... }) →
//   POST /mcp with the JSON-RPC envelope, parse `result.content[0].text` as
//   JSON, return it.

import type {
  IExecuteFunctions,
  IHookFunctions,
  ILoadOptionsFunctions,
  IRequestOptions,
  IDataObject,
  JsonObject,
} from "n8n-workflow";
import { NodeApiError, NodeOperationError } from "n8n-workflow";
import { NO_REDIRECT, requestUrl } from "./tellzmUrls.js";

type Ctx = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

// MCP JSON-RPC endpoint is on the API's host (same host as the OAuth
// credential's accessTokenUrl). n8n's requestOAuth2 helper refuses to attach
// the Bearer token cross-host as a leak-protection measure, so the MCP wire
// MUST live on the same origin as `/oauth/token`. The route accepts Bearer
// tokens via the MCP route's own `resolveConnectionByAccessToken` check.

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let nextId = 1;

export async function mcpCall(
  this: Ctx,
  toolName: string,
  args: Record<string, unknown> = {},
  options: { idempotencyKey?: string } = {},
): Promise<unknown> {
  const credential = await this.getCredentials("tellzmOAuth2Api");
  const url = requestUrl(credential, "/mcp", process.env["TELLZM_MCP_BASE"]);

  const headers: IDataObject = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;

  // Forward the workspace selected on the node (if any) so the server can
  // route the call to the right workspace under the multi-workspace policy.
  const exec = this as Partial<IExecuteFunctions>;
  if (typeof exec.getNodeParameter === "function") {
    try {
      const slug = exec.getNodeParameter.call(this, "workspaceSlug", 0, "") as string;
      if (slug) headers["x-tellzm-workspace-slug"] = slug;
    } catch {
      // No workspaceSlug param on this node (e.g. Trigger node) — skip.
    }
  }

  const body = {
    jsonrpc: "2.0",
    id: nextId++,
    method: "tools/call",
    params: { name: toolName, arguments: args },
  };

  const opts: IRequestOptions = {
    method: "POST",
    url,
    headers,
    body: body as IDataObject,
    json: true,
    ...NO_REDIRECT,
  };

  async function doRequest(): Promise<unknown> {
    return (this as IExecuteFunctions).helpers.requestOAuth2.call(this, "tellzmOAuth2Api", opts as never);
  }

  let raw: unknown;
  try {
    raw = await doRequest.call(this);
  } catch (err) {
    const errAny = err as { statusCode?: number; response?: { status?: number; body?: unknown }; message?: string };
    const status = errAny.statusCode ?? errAny.response?.status;
    if (status === 401) {
      throw new NodeOperationError(
        this.getNode(),
        "TellZM credential is invalid or has been revoked. Re-create the credential to continue.",
        { description: errAny.message ?? "" },
      );
    }
    if (status === 429 || status === 503) {
      const retryAfter = parseRetryAfter(errAny.response?.body) ?? 5;
      await sleep(Math.min(retryAfter * 1000, 60_000));
      try {
        raw = await doRequest.call(this);
      } catch (err2) {
        throw new NodeApiError(this.getNode(), err2 as JsonObject, {
          message: `TellZM API still rate-limited after Retry-After (${retryAfter}s).`,
        });
      }
    } else {
      throw new NodeApiError(this.getNode(), errAny as JsonObject);
    }
  }

  // The Streamable HTTP transport can return either JSON or SSE-framed text.
  // For the simple json mode (our Accept header asks for JSON first), the
  // helper hands us the parsed body.
  const env = raw as
    | { jsonrpc?: string; id?: unknown; result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean }; error?: { code: number; message: string; data?: unknown } }
    | string
    | null
    | undefined;

  if (!env || typeof env === "string") {
    throw new NodeOperationError(
      this.getNode(),
      `TellZM MCP returned an unexpected (non-JSON-RPC) response. Check the TellZM address in the credential.`,
    );
  }
  if (env.error) {
    throw new NodeOperationError(
      this.getNode(),
      `TellZM MCP error: ${env.error.message}`,
      { description: JSON.stringify(env.error.data ?? {}) },
    );
  }
  const result = env.result;
  if (!result) {
    throw new NodeOperationError(this.getNode(), `TellZM MCP response missing result.`);
  }
  const firstText = result.content?.find((c) => c.type === "text")?.text ?? "";
  // Most tools stringify their JSON payload as the first text content. Try
  // to parse; fall back to raw text if the tool returned non-JSON.
  if (result.isError) {
    throw new NodeOperationError(this.getNode(), `TellZM MCP tool error: ${firstText.slice(0, 500)}`);
  }
  if (!firstText) return null;
  try {
    return JSON.parse(firstText);
  } catch {
    return firstText;
  }
}

function parseRetryAfter(body: unknown): number | null {
  if (body && typeof body === "object" && "retryAfter" in body) {
    const v = (body as Record<string, unknown>).retryAfter;
    if (typeof v === "number") return v;
  }
  return null;
}
