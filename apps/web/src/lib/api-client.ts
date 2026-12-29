import { acquisitionHeaderFromCookie, notifyPlanLimitFromApi } from "@edition/client-events";
import { onPolicyViolation } from "@edition/policy-enrollment";
import { sessionOwner } from "./session-owner";
import { tokenIsFor } from "./token-subject";
import { ACQUISITION_HEADER, PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import { API_URL } from "./api-url";
import { reportWorkRefusal } from "./work-refusal";

export { API_URL };

type ApiResponse<T> =
  | {
      success: true;
      data: T;
      meta?: {
        nextCursor?: string;
        signatureCutoverDate?: string | null;
        /** Paged lists (spec 080, `GET /workflows/:id/runs`). */
        page?: number;
        pageSize?: number;
        total?: number;
      };
    }
  | {
      success: false;
      error: { code: string; message: string; details?: unknown };
    };

type ResponseMeta = NonNullable<(Extract<ApiResponse<unknown>, { success: true }>)["meta"]>;

export class ApiError extends Error {
  code: string;
  details?: unknown;
  status: number;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

// Token getter — set by SessionTokenBridge in providers.tsx
let _getToken: (() => Promise<string | null>) | null = null;

export function setTokenGetter(fn: () => Promise<string | null>) {
  _getToken = fn;
}

/**
 * Build an `Authorization` header value for non-JSON requests (file
 * downloads etc) that bypass the standard `request()` helper. Returns
 * undefined if no auth is available.
 */
export async function getAuthHeader(): Promise<string | undefined> {
  if (_getToken) {
    const t = await _getToken();
    if (t) return `Bearer ${t}`;
  }
  const demo = readDemoToken();
  if (demo) return `Bearer demo:${demo}`;
  return undefined;
}

// Feature 060: guest-demo sandbox session token. When set, it takes
// precedence over the Clerk token getter — demo visitors never authenticate
// via Clerk. The token is read from localStorage on every request so the
// frontend doesn't need to wire reactivity for it.
const DEMO_TOKEN_KEY = "axon.demo.token";

export function setDemoToken(token: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(DEMO_TOKEN_KEY, token);
  } catch {
    // ignore
  }
}

export function clearDemoToken() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(DEMO_TOKEN_KEY);
  } catch {
    // ignore
  }
}

/** The stored demo session token, if any (spec 079 T070: the live connection sends it when there is no Clerk token). */
export function getStoredDemoToken(): string | null {
  return readDemoToken();
}

function readDemoToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(DEMO_TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Whether the session owner (`session-owner.ts`) is a signed-in person rather than nobody, not yet known, or a demo session. */
function signedInOwner(): boolean {
  const owner = sessionOwner();
  return typeof owner === "string" && !owner.startsWith("demo:");
}

/** Characters the URL parser removes from anywhere in a URL (WHATWG URL, "remove all ASCII tab or newline"). */
const URL_REMOVED = /[\t\n\r]/g;
/** What the URL parser trims from the end of a URL. */
const URL_TRAILING = /[\u0000-\u0020]+$/;

/**
 * Whether `path` can be sent as it is: it starts with `/` and has no dot
 * segment in any spelling the URL parser normalises (`.`, `..`, `%2e` in any
 * case, a backslash as a separator, tabs or newlines inside), judged on the part
 * before `?` and `#`. A dot segment would let a value placed in the path move
 * the request to another route, with the user's token. Dots inside a segment
 * (`a..b`, `.hidden`) and anything in the query or fragment are fine.
 */
export function isSafeApiPath(path: string): boolean {
  const cleaned = path.replace(URL_REMOVED, "").replace(URL_TRAILING, "");
  const end = cleaned.search(/[?#]/);
  const pathname = (end === -1 ? cleaned : cleaned.slice(0, end)).replace(/\\/g, "/");
  if (!pathname.startsWith("/")) return false;
  // `//host` (or `/\host`, read the same by a browser) names another host.
  if (pathname.startsWith("//")) return false;
  return pathname.split("/").every((segment) => {
    const decoded = segment.replace(/%2e/gi, ".");
    return decoded !== "." && decoded !== "..";
  });
}

/**
 * `owner` (spec 079, T101): the request is made on this person's behalf (as
 * `session-owner.ts` names them), work kept for them while their session
 * ended. It is not sent when the credentials it would carry are someone
 * else's: another person signed in before the page code heard of it. It fails
 * as a 401 `SESSION_CHANGED` without reaching the network. Without credentials
 * it goes as any request does, and the server answers for it.
 */
type RequestOptions = RequestInit & { owner?: string; /** The caller shows a missing right itself, in a sentence of its own. */ showsRefusal?: boolean };

async function requestWithMeta<T>(path: string, requestOptions: RequestOptions = {}): Promise<{ data: T; meta: ResponseMeta }> {
  const { owner, showsRefusal, ...options } = requestOptions;
  // Checked before anything else: a refused path sends nothing at all.
  if (!isSafeApiPath(path)) {
    throw new ApiError("INVALID_PATH", "Refused to send a request to an unsafe path", 0);
  }

  // Only set Content-Type when we're actually sending a body — Fastify's JSON
  // parser rejects empty bodies with `FST_ERR_CTP_EMPTY_JSON_BODY` otherwise.
  const headers: Record<string, string> = {
    ...(options.body !== undefined && options.body !== null
      ? { "Content-Type": "application/json" }
      : {}),
    ...(options.headers as Record<string, string> | undefined),
    // Spec 079 T106: this client reads and writes the single-document page
    // format. The API refuses a block write from a signed-in browser that does
    // not say so: a tab still running the previous web code.
    [PAGE_FORMAT_HEADER]: PAGE_FORMAT,
  };

  // Attach Bearer token. Prefer Clerk when there's a real session; the demo
  // token is only used for guest visitors who don't have a Clerk JWT. This
  // ordering matters: a signed-in user who once clicked "Try the demo" will
  // have axon.demo.token in localStorage, but their real account should still
  // authenticate as themselves, not as the demo identity.
  let attached = false;
  if (_getToken) {
    const token = await _getToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
      attached = true;
    }
  }
  // The demo token only for someone who is not a signed-in person (spec 079 batch A fix round 1): a signed-in person
  // whose token is not available for a moment is never sent as a demo session another tab stored.
  if (!attached && !signedInOwner()) {
    const demoToken = readDemoToken();
    if (demoToken) {
      headers["Authorization"] = `Bearer demo:${demoToken}`;
      attached = true;
    }
  }

  const credential = headers["Authorization"]?.replace(/^Bearer /, "");
  if (owner !== undefined && credential !== undefined && !tokenIsFor(credential, owner)) {
    throw new ApiError("SESSION_CHANGED", "Signed in as someone else", 401);
  }

  // Spec 078 phase 12 (T182, R42): on authenticated requests, send the
  // acquisition cookie's values in x-tellzm-acquisition until the API has
  // stored them — the API stores the record ONCE (create-if-absent) and
  // only for an account younger than 7 days, so sending it on every
  // authenticated request is safe and simple; it is simply ignored once
  // stored (or for an older account). Best-effort: no cookie, no header.
  if (attached && typeof document !== "undefined") {
    const acquisitionHeader = acquisitionHeaderFromCookie(document.cookie);
    if (acquisitionHeader) {
      headers[ACQUISITION_HEADER] = acquisitionHeader;
    }
  }

  const resp = await fetch(`${API_URL}${path}`, {
    ...options,
    credentials: "include",
    headers,
  });

  // 204: done, and there is nothing to read. The delete routes of members, spaces, tables and folders answer so.
  if (resp.status === 204) return { data: undefined as T, meta: {} };

  const json = (await resp.json().catch(() => ({}))) as ApiResponse<T>;

  if (!resp.ok || !json.success) {
    const err = errorOf(json, resp.status);
    notifyPlanLimitFromApi(err.code, err.message, err.details);
    onPolicyViolation(err);
    if (!showsRefusal) reportWorkRefusal(err.message);
    throw new ApiError(err.code, err.message, resp.status, err.details);
  }

  return { data: json.data, meta: json.meta ?? {} };
}

/**
 * The error of a failed answer. The API answers in the envelope; an answer in another shape (a proxy,
 * or Fastify's own {statusCode,error,message}) still gives a code and a message to show.
 */
function errorOf(json: unknown, status: number): { code: string; message: string; details?: unknown } {
  const body = (json ?? {}) as { error?: unknown; message?: unknown };
  const e = body.error;
  if (e && typeof e === "object") {
    const o = e as { code?: unknown; message?: unknown; details?: unknown };
    if (typeof o.message === "string" && o.message) {
      return { code: typeof o.code === "string" ? o.code : "UNKNOWN", message: o.message, details: o.details };
    }
  }
  const message = typeof body.message === "string" && body.message ? body.message : `Request failed (${status})`;
  return { code: typeof e === "string" ? e.toUpperCase().replace(/\W+/g, "_") : "UNKNOWN", message };
}

/**
 * Whether a failed read is asked for again: never when it was refused or is not there (401, 403, 404),
 * which asking again does not change; once for anything else.
 */
/**
 * The words to show for a failed request: the first reason the server gave for a field when it gave one
 * ("title: String must contain at most 500 character(s)"), else its message.
 */
export function errorText(err: unknown, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  const details = err.details;
  if (details && typeof details === "object" && !Array.isArray(details)) {
    for (const [field, reasons] of Object.entries(details as Record<string, unknown>)) {
      const first = Array.isArray(reasons) ? reasons[0] : undefined;
      if (typeof first === "string" && first) return field === "_root" ? first : `${field}: ${first}`;
    }
  }
  return err.message || fallback;
}

export function retryUnlessRefused(failureCount: number, err: unknown): boolean {
  if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) return false;
  return failureCount < 1;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return (await requestWithMeta<T>(path, options)).data;
}

export const api = {
  /** `signal` cancels the request (the page editor gives up on a read that never answers). */
  get: <T>(path: string, options?: { signal?: AbortSignal }) => request<T>(path, options?.signal ? { signal: options.signal } : {}),
  getWithMeta: <T>(path: string) => requestWithMeta<T>(path),
  post: <T>(path: string, body?: unknown, options?: { headers?: Record<string, string>; showsRefusal?: boolean }) =>
    request<T>(path, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
      ...(options?.headers ? { headers: options.headers } : {}),
      ...(options?.showsRefusal ? { showsRefusal: true } : {}),
    }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    }),
  /**
   * `keepalive` lets the request outlive the page (a save sent while the tab is
   * hidden or closing). Browsers refuse a keepalive body over 64 KiB in all, so
   * the caller decides when it applies.
   */
  put: <T>(path: string, body?: unknown, options?: { headers?: Record<string, string>; keepalive?: boolean; signal?: AbortSignal; owner?: string }) =>
    request<T>(path, {
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
      ...(options?.headers ? { headers: options.headers } : {}),
      ...(options?.keepalive ? { keepalive: true } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.owner !== undefined ? { owner: options.owner } : {}),
    }),
  delete: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "DELETE",
      body: body ? JSON.stringify(body) : undefined,
    }),
};
