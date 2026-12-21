/**
 * Error-reporter instrumentation (spec 078 T100, research R17).
 *
 * Loaded FIRST — before any route module — via the `--import` preload in the
 * start command (apps/api/package.json `start`, apps/api/Dockerfile CMD) and
 * also as the first import of src/index.ts (module cache makes the double
 * load a single execution), so instrumentation is active before routes load.
 *
 * The scrubber (scrubEvent) must never leak into an error report:
 *   - the access token in the five public URL shapes (/data-apis/<token>,
 *     /v/<token>, /forms/public/<token>, /webhooks/inbound/<id>,
 *     /invite/<token>) — wherever a URL string appears;
 *   - cookies and the authorization header;
 *   - email addresses.
 *
 * scrubEvent is a pure exported function so the tests
 * (lib/__tests__/instrument.test.ts) can call it directly.
 */
import * as Sentry from "@sentry/node";

const FILTERED = "[filtered]";

/**
 * The five public URL shapes that carry a bearer-secret path segment.
 * Applied to any string in the event, so paths, full URLs, breadcrumb
 * messages and extra payloads are all covered. The match keeps the prefix
 * and everything after the token segment (e.g. /data-apis/<token>/records
 * -> /data-apis/[filtered]/records) so the report stays debuggable.
 */
const TOKEN_URL_PATTERNS: readonly RegExp[] = [
  /\/data-apis\/([^/?#\s]+)/g,
  /\/v\/([^/?#\s]+)/g,
  /\/forms\/public\/([^/?#\s]+)/g,
  /\/webhooks\/inbound\/([^/?#\s]+)/g,
  /\/invite\/([^/?#\s]+)/g,
];

/** Plain-text email shape — deliberately conservative (TLD required) so
 * version strings, hosts without a TLD and handles don't match. */
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Strip tokens in the five shapes and email addresses from one string. */
function scrubString(value: string): string {
  let out = value.replace(EMAIL_PATTERN, FILTERED);
  for (const pattern of TOKEN_URL_PATTERNS) {
    out = out.replace(pattern, (match: string, token: string) => {
      return match.slice(0, match.length - token.length) + FILTERED;
    });
  }
  return out;
}

/** Deep-walk an event-shaped value, scrubbing every string. */
function deepScrubStrings(value: unknown): unknown {
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map(deepScrubStrings);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = deepScrubStrings(child);
    }
    return out;
  }
  return value;
}

/**
 * Return a scrubbed copy of the event: a new object, input untouched.
 * Generic so the SDK's narrow event flavours (e.g. ErrorEvent from
 * beforeSend) flow through unchanged.
 */
export function scrubEvent<E extends Sentry.Event>(event: E): E {
  const clone = structuredClone(event);
  // Dedicated structures: identity, cookies, auth header — dropped, not
  // rewritten, so no partial value survives in a shifted field.
  if (clone.user) delete clone.user.email;
  if (clone.request) delete clone.request.cookies;
  const headers = clone.request?.headers;
  if (headers) {
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (lower === "cookie" || lower === "authorization") delete headers[key];
    }
  }
  return deepScrubStrings(clone) as E;
}

/**
 * Initialise the vendor SDK only when a DSN is configured. Without a DSN
 * (dev, tests, UAT without reporting) nothing is initialised and capture*
 * calls remain inert no-ops.
 */
export function initErrorReporter(): void {
  const dsn = process.env["SENTRY_DSN"];
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env["NODE_ENV"] ?? "development",
    tracesSampleRate: 0.1,
    beforeSend: (event) => scrubEvent(event),
  });
}

/**
 * Report an error from a non-request context (the BullMQ workers, spec 078
 * T101) through the same scrubbed reporter index.ts uses. Inert without a
 * DSN — the same contract as initErrorReporter — so tests and unreported
 * environments pay nothing. Reporting itself must never throw.
 */
export function reportError(
  err: unknown,
  context?: { tags?: Record<string, string>; extra?: Record<string, unknown> },
): void {
  if (!process.env["SENTRY_DSN"]) return;
  try {
    Sentry.captureException(err, context);
  } catch {
    // best-effort — a reporting failure must never take a worker down
  }
}

initErrorReporter();
