// Centralized request helper for every Axon action node. Wraps n8n's
// built-in OAuth2 request helper with three platform-specific niceties:
//
//   1. Auto-refresh: n8n's requestOAuth2 already refreshes on 401, but we
//      surface a clean "credential revoked" error if the refresh itself
//      fails (workspace admin revoked the connection).
//   2. Retry-After: on 429/503 with Retry-After, sleep and retry ONCE.
//      The platform's per-credential limiter (T013) issues these.
//   3. Idempotency-Key: if the caller passes one, forward as a header.
//
// Surface-area parity with n8n's `IExecuteFunctions.helpers.requestOAuth2`,
// but with our extra behavior layered on top.

import type {
  IExecuteFunctions,
  IHookFunctions,
  ILoadOptionsFunctions,
  IRequestOptions,
  IHttpRequestMethods,
  JsonObject,
  IDataObject,
} from "n8n-workflow";
import { NodeApiError, NodeOperationError } from "n8n-workflow";
import { NO_REDIRECT, requestUrl } from "./tellzmUrls.js";

type Ctx = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

export type AxonRequestOptions = {
  qs?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  // For ILoadOptionsFunctions, helpers.requestOAuth2 still exists; this
  // helper covers all three contexts uniformly.
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function apiRequest(
  this: Ctx,
  method: IHttpRequestMethods,
  path: string,
  options: AxonRequestOptions = {},
): Promise<JsonObject | JsonObject[]> {
  const credential = await this.getCredentials("tellzmOAuth2Api");
  const url = requestUrl(credential, path, process.env["TELLZM_API_BASE"]);

  const headers: IDataObject = {
    "content-type": "application/json",
    ...(options.headers ?? {}),
  };
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;

  // Feature 060 — forward the workspace selected on the node (if any) so the
  // API can route the request to the right workspace under a multi-workspace
  // credential. `getNodeParameter` is only available on IExecuteFunctions; in
  // load-options / hook contexts there is no workspace selector to read.
  const exec = this as Partial<IExecuteFunctions>;
  if (typeof exec.getNodeParameter === "function") {
    try {
      const slug = exec.getNodeParameter.call(this, "workspaceSlug", 0, "") as string;
      if (slug) headers["x-tellzm-workspace-slug"] = slug;
    } catch {
      // No workspaceSlug param on this node (e.g. Trigger node) — skip.
    }
  }

  // Note: n8n's legacy `requestOAuth2` helper returns the parsed JSON body
  // directly — it does NOT respect `returnFullResponse`. So we must NOT pass
  // that flag, and we must NOT try to read `.body` off the return value.
  // (We previously did, which made every load-options call resolve to
  // `undefined?.data?.something` → empty.)
  const opts: IRequestOptions = {
    method,
    url,
    headers,
    qs: (options.qs as IDataObject) ?? undefined,
    body: options.body as IDataObject,
    json: true,
    ...NO_REDIRECT,
  };

  async function doRequest(): Promise<unknown> {
    return (this as IExecuteFunctions).helpers.requestOAuth2.call(this, "tellzmOAuth2Api", opts as never);
  }

  let body: unknown;
  try {
    body = await doRequest.call(this);
  } catch (err) {
    // n8n's helper throws on non-2xx with .response populated.
    const errAny = err as { statusCode?: number; response?: { status?: number; body?: unknown }; message?: string };
    const status = errAny.statusCode ?? errAny.response?.status;
    if (status === 401) {
      throw new NodeOperationError(
        this.getNode(),
        "Axon credential is invalid or has been revoked. Re-create the credential to continue.",
        { description: errAny.message ?? "" },
      );
    }
    if (status === 429 || status === 503) {
      // Retry once after Retry-After.
      const retryAfter = parseRetryAfter(errAny.response?.body) ?? 5;
      await sleep(Math.min(retryAfter * 1000, 60_000));
      try {
        body = await doRequest.call(this);
      } catch (err2) {
        throw new NodeApiError(this.getNode(), err2 as JsonObject, {
          message: `Axon API still rate-limited after Retry-After (${retryAfter}s).`,
        });
      }
    } else {
      throw new NodeApiError(this.getNode(), errAny as JsonObject);
    }
  }

  return body as JsonObject | JsonObject[];
}

function parseRetryAfter(body: unknown): number | null {
  // The API includes Retry-After in the response header, but n8n's helper
  // already follows it. This fallback inspects the body for a hint just in
  // case the receiver passed it through.
  if (body && typeof body === "object" && "retryAfter" in body) {
    const v = (body as Record<string, unknown>).retryAfter;
    if (typeof v === "number") return v;
  }
  return null;
}
