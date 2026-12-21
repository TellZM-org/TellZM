/**
 * SSRF-hardened fetch for "attach a file from this URL".
 *
 * A caller supplies the URL and OUR server makes the request, from inside our
 * network. Left alone that is a read primitive against everything the server
 * can reach: the cloud metadata endpoint, Railway's private network
 * (`*.internal`), the database, Redis, MinIO. The old check was a regex
 * over the hostname string, which misses IPv6 literals (`[::1]`), IPv4-mapped
 * IPv6 (`[::ffff:7f00:1]`), every private range except loopback, names that
 * merely RESOLVE to a private address, and anything reached by a redirect —
 * and it read the whole body before looking at its size.
 *
 * What this does instead:
 *  - the ADDRESS is what is judged, never the hostname text: IP literals are
 *    checked directly (they skip DNS entirely), and names are checked inside a
 *    guarded `lookup` that runs at CONNECT time. Validating the very address the
 *    socket then uses closes the resolve-then-fetch gap DNS rebinding relies on.
 *  - redirects are followed manually, each hop re-validated (scheme, literal,
 *    resolved address), with a hop limit.
 *  - the body is streamed against `maxBytes` and aborted the moment it passes —
 *    a hostile source cannot make us buffer an unbounded response.
 *  - one overall deadline covers connect + redirects + body.
 *
 * Built on node:http(s) rather than global fetch because fetch exposes no
 * connect-time hook to pin the address. `Accept-Encoding: identity` keeps the
 * byte count honest (no decompression to account for).
 */
import { networkFailure } from "./network-failure.js";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

// ─── Address classification ────────────────────────────────────────────────

function parseIPv4(s: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = [m[1]!, m[2]!, m[3]!, m[4]!];
  // A leading zero is an octal spelling in some parsers; refuse rather than guess.
  if (o.some((p) => p.length > 1 && p.startsWith("0"))) return null;
  const n = o.map(Number) as [number, number, number, number];
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
}

function isPublicV4(a: number, b: number, c: number): boolean {
  if (a === 0) return false; // "this network"
  if (a === 10) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local, incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** Eight 16-bit groups, or null when `ip` is not a well-formed IPv6 address. */
function parseIPv6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  if (s.includes("%")) return null; // zone ids have no place in a fetch target

  // A dotted IPv4 tail occupies the last two groups.
  let tail: [number, number] | null = null;
  const lastColon = s.lastIndexOf(":");
  const maybeV4 = s.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    const v4 = parseIPv4(maybeV4);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (str: string): string[] => (str === "" ? [] : str.split(":"));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];

  let all: string[];
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    all = head;
  } else {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null; // "::" must stand for at least one group
    all = [...head, ...Array<string>(missing).fill("0"), ...rest];
  }
  if (!all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;

  const n = all.map((g) => parseInt(g, 16));
  if (tail) {
    n[6] = tail[0];
    n[7] = tail[1];
  }
  return n;
}

function isPublicV6(h: number[]): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [number, number, number, number, number, number, number, number];
  // ::/96 — unspecified, loopback (::1) and the deprecated IPv4-compatible range.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return false;
  // ::ffff:0:0/96 — IPv4-mapped. The address means its embedded IPv4.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPublicV4(h6 >> 8, h6 & 0xff, h7 >> 8);
  }
  // ::ffff:0:0:0/96 — IPv4-translated (SIIT): ::ffff:0:a.b.c.d. Same: judge the embedded IPv4.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isPublicV4(h6 >> 8, h6 & 0xff, h7 >> 8);
  }
  if (h0 === 0x100 && h1 === 0 && h2 === 0 && h3 === 0) return false; // 100::/64 discard-only
  // 64:ff9b::/96 — NAT64. Same: judge the embedded IPv4. 64:ff9b:1::/48 is local-use.
  if (h0 === 0x64 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPublicV4(h6 >> 8, h6 & 0xff, h7 >> 8);
    return false;
  }
  if (h0 === 0x2002) return isPublicV4(h1 >> 8, h1 & 0xff, h2 >> 8); // 6to4: embedded IPv4
  if (h0 === 0x2001 && h1 === 0) return false; // Teredo
  if (h0 === 0x2001 && h1 === 0x0db8) return false; // documentation
  if ((h0 & 0xfe00) === 0xfc00) return false; // fc00::/7 unique-local
  if ((h0 & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((h0 & 0xffc0) === 0xfec0) return false; // fec0::/10 deprecated site-local
  if ((h0 & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  return true;
}

/**
 * True only for a well-formed, globally routable unicast address. Fails closed:
 * anything unparseable is NOT public.
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) return isPublicV4(v4[0], v4[1], v4[2]);
  const v6 = parseIPv6(ip);
  return v6 ? isPublicV6(v6) : false;
}

// ─── Fetch ─────────────────────────────────────────────────────────────────

export type SafeFetchOptions = {
  /** Hard cap on the response body. The download is aborted once it passes. */
  maxBytes: number;
  /** One deadline for connect + redirects + body. Default 15 s. */
  timeoutMs?: number;
  /** Redirect hops followed before giving up. Default 3. */
  maxRedirects?: number;
  /**
   * Which resolved/literal addresses may be contacted. Defaults to
   * `isPublicAddress`. Exists so tests can reach a loopback server; production
   * callers must not pass it.
   */
  isAllowedAddress?: (ip: string) => boolean;
};

export type SafeFetchFailure =
  | "BAD_URL"
  | "BLOCKED_HOST"
  | "TOO_MANY_REDIRECTS"
  | "TOO_LARGE"
  | "TIMEOUT"
  | "HTTP_STATUS"
  | "NETWORK";

export type SafeFetchFailureResult = {
  ok: false;
  reason: SafeFetchFailure;
  message: string;
  status?: number;
};

export type SafeFetchResult =
  | { ok: true; bytes: Buffer; contentType: string | null; finalUrl: string }
  | SafeFetchFailureResult;

const fail = (reason: SafeFetchFailure, message: string, status?: number): SafeFetchFailureResult => ({
  ok: false,
  reason,
  message,
  ...(status !== undefined ? { status } : {}),
});

const MESSAGES: Record<Exclude<SafeFetchFailure, "HTTP_STATUS">, string> = {
  BAD_URL: "The URL is not a valid http(s) address",
  BLOCKED_HOST: "The URL points to an address that is not allowed",
  TOO_MANY_REDIRECTS: "The URL redirected too many times",
  TOO_LARGE: "The file at the URL is larger than the allowed size",
  TIMEOUT: "The source did not respond in time",
  NETWORK: "Could not reach the source",
};

class BlockedAddressError extends Error {
  readonly code = "ESSRF_BLOCKED";
  constructor() {
    super("address not allowed");
  }
}

/**
 * `lookup` for http(s).request: resolve every address, refuse the whole name if
 * ANY of them is disallowed (a name with one private A record is a rebinding
 * setup), and hand the socket only addresses we have just vetted.
 *
 * Node's autoSelectFamily path calls lookup with `all: true` and expects an
 * array back; the legacy path expects a single address. Both are handled.
 */
function guardedLookup(allowed: (ip: string) => boolean): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { family: options.family, hints: options.hints, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      if (addresses.length === 0 || addresses.some((a) => !allowed(a.address))) {
        return callback(new BlockedAddressError(), "", 4);
      }
      if (options.all) return callback(null, addresses);
      const first = addresses[0]!;
      return callback(null, first.address, first.family);
    });
  };
}

type InternalInit = {
  method: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
};

type RedirectStep = { kind: "redirect"; location: string; status: number };
type Step = { kind: "result"; result: SafeFetchResult } | RedirectStep;
type RequestStep = { kind: "result"; result: SafeRequestResult } | RedirectStep;

type InternalStep = { kind: "result"; result: SafeFetchResult | SafeRequestResult } | RedirectStep;

/**
 * One HTTP exchange against an already-parsed URL. Shared by safeFetchBytes
 * (download mode: any non-2xx is an HTTP_STATUS failure) and safeRequest
 * (request mode: ANY status is returned for the caller to interpret —
 * a 4xx/5xx from a chosen endpoint is a delivery outcome, not an error).
 */
async function requestOnceInternal(
  url: URL,
  init: InternalInit,
  allowed: (ip: string) => boolean,
  maxBytes: number,
  timeoutMs: number,
  mode: "download" | "request",
): Promise<InternalStep> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { kind: "result", result: fail("BAD_URL", MESSAGES.BAD_URL) };
  }
  // WHATWG URL has already normalised decimal/hex/octal/short IPv4 spellings
  // (http://2130706433/ → 127.0.0.1) and keeps IPv6 in brackets.
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (host === "") {
    return { kind: "result", result: fail("BAD_URL", MESSAGES.BAD_URL) };
  }
  // A literal never reaches `lookup`, so it must be judged here.
  if (net.isIP(host) !== 0 && !allowed(host)) {
    return { kind: "result", result: fail("BLOCKED_HOST", MESSAGES.BLOCKED_HOST) };
  }

  const transport = url.protocol === "https:" ? https : http;

  const headers: Record<string, string> = {
    "user-agent": "Tellzm-Fetch/1.0",
    accept: "*/*",
    "accept-encoding": "identity",
    ...init.headers,
  };
  if (init.body !== undefined && headers["content-length"] === undefined) {
    headers["content-length"] = String(
      typeof init.body === "string" ? Buffer.byteLength(init.body) : init.body.length,
    );
  }

  return new Promise<InternalStep>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (step: InternalStep): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(step);
    };
    const finishFail = (reason: SafeFetchFailure, status?: number, why?: string | null): void =>
      finish({
        kind: "result",
        result: fail(reason, why ?? (reason === "HTTP_STATUS" ? `Source returned ${status}` : MESSAGES[reason]), status),
      });

    const req = transport.request(
      url,
      {
        method: init.method,
        lookup: guardedLookup(allowed),
        agent: false,
        headers,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;

        if (status >= 300 && status < 400 && location) {
          res.resume();
          req.destroy();
          return finish({ kind: "redirect", location, status });
        }
        // Download mode keeps the strict "2xx only" contract; request mode
        // hands any status to the caller (the body may still matter to it).
        if (mode === "download" && (status < 200 || status >= 300)) {
          res.resume();
          req.destroy();
          return finishFail("HTTP_STATUS", status);
        }

        // Refuse on the announced size before reading a byte…
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          return finishFail("TOO_LARGE");
        }

        // …and enforce it on the actual stream, because the header can lie or be absent.
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            return finishFail("TOO_LARGE");
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (mode === "download") {
            const type = res.headers["content-type"];
            finish({
              kind: "result",
              result: {
                ok: true,
                bytes: Buffer.concat(chunks),
                contentType: typeof type === "string" ? type : null,
                finalUrl: url.toString(),
              },
            });
          } else {
            finish({
              kind: "result",
              result: {
                ok: true,
                status,
                headers: res.headers,
                bytes: Buffer.concat(chunks),
                finalUrl: url.toString(),
              },
            });
          }
        });
        // A body cut off mid-stream is a failure, not a short file.
        res.on("error", () => finishFail("NETWORK"));
        res.on("close", () => finishFail("NETWORK"));
      },
    );

    req.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ESSRF_BLOCKED") finishFail("BLOCKED_HOST");
      else finishFail("NETWORK", undefined, networkFailure(err));
    });
    timer = setTimeout(() => {
      req.destroy();
      finishFail("TIMEOUT");
    }, timeoutMs);
    if (init.body !== undefined) {
      req.write(init.body);
    }
    req.end();
  });
}

/** Mode-tagged view of the shared exchange, so callers get precise types. */
async function requestOnceTyped<M extends "download" | "request">(
  url: URL,
  init: InternalInit,
  allowed: (ip: string) => boolean,
  maxBytes: number,
  timeoutMs: number,
  mode: M,
): Promise<M extends "download" ? Step : RequestStep> {
  const step = await requestOnceInternal(url, init, allowed, maxBytes, timeoutMs, mode);
  // The runtime shape is guaranteed by `mode`; the internal union only exists
  // because both modes share one implementation.
  return step as M extends "download" ? Step : RequestStep;
}

/** Download `rawUrl` into memory, refusing internal targets and bounding size and time. */
export async function safeFetchBytes(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const allowed = opts.isAllowedAddress ?? isPublicAddress;
  const maxRedirects = opts.maxRedirects ?? 3;
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);

  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    return fail("BAD_URL", MESSAGES.BAD_URL);
  }

  for (let hop = 0; ; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return fail("TIMEOUT", MESSAGES.TIMEOUT);

    const step = await requestOnceTyped(current, { method: "GET" }, allowed, opts.maxBytes, remaining, "download");
    if (step.kind === "result") return step.result;

    if (hop >= maxRedirects) return fail("TOO_MANY_REDIRECTS", MESSAGES.TOO_MANY_REDIRECTS);
    try {
      current = new URL(step.location, current);
    } catch {
      return fail("BAD_URL", MESSAGES.BAD_URL);
    }
  }
}

// ─── safeRequest: any-method requests to customer-chosen URLs ──────────────

export type SafeRequestMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type SafeRequestOptions = {
  method?: SafeRequestMethod;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Hard cap on the response body. The download is aborted once it passes. */
  maxBytes: number;
  /** One deadline for connect + redirects + body. Default 15 s. */
  timeoutMs?: number;
  /**
   * Redirect hops followed before giving up. Default 3 for GET; any other
   * method follows none — a 3xx answer to a POST arrives as a RESULT with the
   * 3xx status (spec 078 T225), so the request is never re-sent to the
   * Location target.
   */
  maxRedirects?: number;
  /**
    * Which resolved/literal addresses may be contacted. Defaults to
    * `isPublicAddress`. Exists so tests can reach a loopback server; production
    * callers must not pass it.
    */
  isAllowedAddress?: (ip: string) => boolean;
};

export type SafeRequestResult =
  | {
      ok: true;
      status: number;
      headers: http.IncomingHttpHeaders;
      bytes: Buffer;
      finalUrl: string;
    }
  | SafeFetchFailureResult;

/**
 * OUTBOUND_ALLOWED_HOSTS — exact host names that may be contacted even though
 * they resolve to a private address (a self-hosted automation tool on the
 * same private network). Unset or empty = none. Read per call so operators can
 * change it without a restart; the value is never logged.
 *
 * Scope (documented per spec 078 T225): the allowance is by NAME only — every
 * PORT of a listed host, and for EVERY workspace (there is no per-workspace
 * or per-port config). Listing a host trusts it as an outbound destination
 * from any customer-chosen URL this server makes: generic REST integrations,
 * event subscriptions and workflow webhooks alike.
 */
function readOutboundAllowedHosts(): Set<string> {
  const raw = process.env["OUTBOUND_ALLOWED_HOSTS"];
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h !== ""),
  );
}

function hostOf(url: URL): string {
  return url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
}

/**
 * Which addresses a request to this URL may reach. The env allowance is by host
 * NAME: a listed name may resolve private, so its connect-time lookup must accept
 * whatever it resolves to. Everything else is judged by the strict predicate.
 */
function addressRule(url: URL, allowedHosts: Set<string>, otherwise: (ip: string) => boolean): (ip: string) => boolean {
  return allowedHosts.has(hostOf(url).toLowerCase()) ? () => true : otherwise;
}

/**
 * Agents for a client that makes its own requests (the object store's) to an
 * endpoint somebody typed in: the same rule as safeRequest. Null is the client's
 * own public endpoint. Throws for a literal address that is not allowed, because
 * Node asks no `lookup` for one.
 */
export function guardedAgents(endpoint: string | null): { httpAgent: http.Agent; httpsAgent: https.Agent } {
  let allowed = isPublicAddress;
  if (endpoint !== null) {
    const url = new URL(endpoint);
    allowed = addressRule(url, readOutboundAllowedHosts(), isPublicAddress);
    if (net.isIP(hostOf(url)) !== 0 && !allowed(hostOf(url))) throw new BlockedAddressError();
  }
  const lookup = guardedLookup(allowed);
  return { httpAgent: new http.Agent({ lookup }), httpsAgent: new https.Agent({ lookup }) };
}

/**
 * Make an outbound HTTP request to a caller-supplied URL with the same
 * guarantees as safeFetchBytes — the ADDRESS is judged (literals directly,
 * names at connect time, so resolve-then-fetch and DNS rebinding are closed),
 * redirects are re-validated per hop, the response body is capped, and one
 * deadline covers everything. Unlike safeFetchBytes, ANY HTTP status is a
 * successful result: the caller decides what a 4xx/5xx means for its delivery.
 */
export async function safeRequest(rawUrl: string, opts: SafeRequestOptions): Promise<SafeRequestResult> {
  const method = (opts.method ?? "GET").toUpperCase();
  const baseAllowed = opts.isAllowedAddress ?? isPublicAddress;
  const allowedHosts = readOutboundAllowedHosts();
  const allowedFor = (u: URL) => addressRule(u, allowedHosts, baseAllowed);

  const maxRedirects = opts.maxRedirects ?? (method === "GET" ? 3 : 0);
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);

  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    return fail("BAD_URL", MESSAGES.BAD_URL);
  }

  const init: InternalInit = { method, headers: opts.headers, body: opts.body };

  for (let hop = 0; ; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return fail("TIMEOUT", MESSAGES.TIMEOUT);

    const step = await requestOnceTyped(current, init, allowedFor(current), opts.maxBytes, remaining, "request");
    if (step.kind === "result") return step.result;

    // Spec 078 T225 — a 3xx answer to a non-GET is a RESULT, not a failure.
    // It used to be reported as TOO_MANY_REDIRECTS, so the webhook worker
    // wrote no delivery row for it and BullMQ retried a delivery that could
    // never succeed. The status travels like any other ("the caller decides
    // what it means"); the redirect target is still never requested and the
    // caller's body is not re-sent anywhere.
    if (method !== "GET") {
      return {
        ok: true,
        status: step.status,
        headers: {},
        bytes: Buffer.alloc(0),
        finalUrl: current.toString(),
      };
    }
    if (hop >= maxRedirects) return fail("TOO_MANY_REDIRECTS", MESSAGES.TOO_MANY_REDIRECTS, step.status);
    let next: URL;
    try {
      next = new URL(step.location, current);
    } catch {
      return fail("BAD_URL", MESSAGES.BAD_URL);
    }
    // A redirect to another origin gets none of the caller's own headers: they
    // may carry a credential meant for the first host only (Authorization, an
    // API-key header under any name, a cookie). Only content negotiation
    // headers travel on. Once dropped they stay dropped for later hops.
    if (next.origin !== current.origin) {
      init.headers = negotiationHeadersOnly(init.headers);
    }
    current = next;
  }
}

const CROSS_ORIGIN_SAFE_HEADERS = new Set(["accept", "accept-language", "user-agent"]);

function negotiationHeadersOnly(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return headers;
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())) kept[name] = value;
  }
  return kept;
}

// ─── Save-time URL check ───────────────────────────────────────────────────

export type OutboundUrlCheck =
  | { ok: true }
  | { ok: false; reason: "BAD_URL" | "BLOCKED_HOST"; message: string };

/**
 * Judge a URL at SAVE time, before it is stored and later contacted. Only
 * what can be known without a network round-trip is checked: the scheme must
 * be http(s), and a literal private address is refused outright. A host NAME
 * is accepted here — it is judged at connect time by safeRequest (so the
 * operator's OUTBOUND_ALLOWED_HOSTS still applies at that point).
 */
export function checkOutboundUrl(rawUrl: string): OutboundUrlCheck {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "BAD_URL", message: MESSAGES.BAD_URL };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "BAD_URL", message: MESSAGES.BAD_URL };
  }
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  if (host === "") {
    return { ok: false, reason: "BAD_URL", message: MESSAGES.BAD_URL };
  }
  if (net.isIP(host) !== 0 && !isPublicAddress(host)) {
    return { ok: false, reason: "BLOCKED_HOST", message: MESSAGES.BLOCKED_HOST };
  }
  return { ok: true };
}
