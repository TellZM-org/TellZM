/**
 * Helpers and anonymous API client for published pages (spec 078 T217).
 *
 * Calls GET and POST /public/:workspaceSlug/:pageSlug without any Clerk
 * session, Authorization header, or cookies (`credentials: "omit"`).
 * Normalises blocks to the six reader-facing fields only:
 *   id, type, content, props, parent, order
 * (accepting the API's `parentBlockId` / `position` aliases).
 *
 * The API sends each visible block in the canonical form of `@axon/page-doc`
 * (spec 079): `content` is one document node, the attributes that live in
 * `props` (heading level, code language, callout icon and colour, image
 * address) are there; a hidden block has `content: null` and `props: {}`.
 * `content` is passed through untouched here; `PublicBlockRenderer` reads it
 * (and still accepts the older shapes).
 */
import type { PublicPublishedPageDTO } from "@axon/shared-types";
import { API_URL, serverApiUrl } from "./api-url";

export type PublicBlock = {
  id: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  parent: string | null;
  order: number;
};

export class PublicPageError extends Error {
  code: string;
  status: number;
  retryAfterSeconds: number | null;

  constructor(
    code: string,
    message: string,
    status: number,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "PublicPageError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

type PublicApiEnvelope<T> =
  | { success: true; data: T }
  | { success: false; error?: { code?: string; message?: string } };

/**
 * Build the web reader URL path for a published page from workspaceSlug and
 * pageSlug. The API's PublishedPageDTO does not return `publicUrl`.
 */
export function buildPublicPagePath(workspaceSlug: string, pageSlug: string): string {
  return `/p/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(pageSlug)}`;
}

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const ALLOWED_IMAGE_PROTOCOLS = new Set(["http:", "https:"]);
// Reject ASCII control chars (e.g. tab/newline/NUL) that browsers strip when
// parsing schemes like "java\tscript:".
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function sanitizeUrlWithProtocols(raw: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!allowed.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Allow only http, https, and mailto URLs in rendered links. */
export function sanitizeLinkUrl(raw: unknown): string | null {
  return sanitizeUrlWithProtocols(raw, ALLOWED_LINK_PROTOCOLS);
}

const STORED_LINK_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:", "tel:"]);
/** A path on this site: one leading slash, and the next character is not a
 *  second slash or a backslash (browsers read both as the start of a host). */
const SAME_ORIGIN_PATH_RE = /^\/(?![/\\])/;

/**
 * The address a stored value may be linked or navigated to, or null when it
 * must be shown as plain text (or, for a navigation, do nothing).
 *
 * Allowed: http, https, mailto and tel addresses, and paths on this site that
 * start with exactly one `/`. Everything else is refused, including
 * `javascript:`, `data:`, protocol-relative `//host` and values without a
 * scheme such as `example.com`, which a browser would read as a path inside
 * the app.
 */
export function safeLinkHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  if (SAME_ORIGIN_PATH_RE.test(trimmed)) return trimmed;
  return sanitizeUrlWithProtocols(trimmed, STORED_LINK_PROTOCOLS);
}

/**
 * Like `safeLinkHref`, for an attachment: it may also be a `blob:` address or
 * a `data:` address, unless the data is a markup type a browser would run as
 * a page (HTML, SVG, XHTML or any other XML).
 */
export function safeAttachmentHref(raw: unknown): string | null {
  const link = safeLinkHref(raw);
  if (link) return link;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  const scheme = trimmed.slice(0, trimmed.indexOf(":") + 1).toLowerCase();
  if (scheme === "blob:") return sanitizeUrlWithProtocols(trimmed, BLOB_PROTOCOL);
  if (scheme !== "data:") return null;
  const comma = trimmed.indexOf(",");
  if (comma < 0) return null;
  const mediaType = (trimmed.slice("data:".length, comma).split(";")[0] ?? "").trim().toLowerCase();
  return isMarkupMediaType(mediaType) ? null : trimmed;
}

const MARKUP_SUBTYPES: ReadonlySet<string> = new Set(["html", "xhtml+xml", "xml", "xsl"]);

/**
 * Whether a `data:` media type is one a browser would run as a page, judged
 * on the exact type and subtype: HTML, XHTML, XML, XSL and every `+xml`
 * subtype (SVG, XSLT, RSS …). Office files (`vnd.openxmlformats-…`) are not.
 * An empty type means `text/plain`; any other type without a single `/`
 * between a type and a subtype is refused.
 */
function isMarkupMediaType(mediaType: string): boolean {
  if (mediaType === "") return false;
  const parts = mediaType.split("/");
  if (parts.length !== 2) return true;
  const [type, subtype] = parts;
  if (!type || !subtype) return true;
  return MARKUP_SUBTYPES.has(subtype) || subtype.endsWith("+xml");
}

const BLOB_PROTOCOL: ReadonlySet<string> = new Set(["blob:"]);

/** Allow only http and https URLs in rendered images. */
export function sanitizeImageUrl(raw: unknown): string | null {
  return sanitizeUrlWithProtocols(raw, ALLOWED_IMAGE_PROTOCOLS);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extract ONLY the six allowed reader fields (`id`, `type`, `content`,
 * `props`, `parent`, `order`) from each stored block and sort by `order`.
 * Accepts the API's `parentBlockId` and `position` fields as `parent` and
 * `order`, and ignores every other property on the stored object.
 */
export function parsePublicBlocks(rawBlocks: unknown): PublicBlock[] {
  if (!Array.isArray(rawBlocks)) return [];

  const indexed: Array<{ block: PublicBlock; index: number }> = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const entry = rawBlocks[i];
    if (!isPlainRecord(entry)) continue;

    const id = typeof entry["id"] === "string" ? entry["id"].trim() : "";
    const type = typeof entry["type"] === "string" ? entry["type"].trim() : "";
    if (!id || !type) continue;

    const content = "content" in entry ? entry["content"] : null;
    const props = isPlainRecord(entry["props"]) ? { ...entry["props"] } : {};

    const rawParent = "parent" in entry ? entry["parent"] : entry["parentBlockId"];
    const parent = typeof rawParent === "string" && rawParent.trim() ? rawParent : null;

    const rawOrder = "order" in entry ? entry["order"] : entry["position"];
    const order = typeof rawOrder === "number" && Number.isFinite(rawOrder) ? rawOrder : i;

    indexed.push({
      block: { id, type, content, props, parent, order },
      index: i,
    });
  }

  indexed.sort((a, b) => (a.block.order !== b.block.order ? a.block.order - b.block.order : a.index - b.index));
  return indexed.map((item) => item.block);
}

function parseRetryAfter(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

function publicApiEndpoint(workspaceSlug: string, pageSlug: string): string {
  const base = typeof window === "undefined" ? serverApiUrl() : API_URL;
  return `${base}/public/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(pageSlug)}`;
}

async function parsePublicResponse(resp: Response): Promise<PublicPublishedPageDTO> {
  const retryAfter = parseRetryAfter(resp.headers.get("Retry-After"));
  let json: PublicApiEnvelope<PublicPublishedPageDTO> | null = null;
  try {
    json = (await resp.json()) as PublicApiEnvelope<PublicPublishedPageDTO>;
  } catch {
    json = null;
  }

  if (!resp.ok || !json || !json.success) {
    const code =
      json && !json.success && typeof json.error?.code === "string"
        ? json.error.code
        : resp.status === 404
          ? "NOT_FOUND"
          : resp.status === 410
            ? "GONE"
            : resp.status === 429
              ? "RATE_LIMITED"
              : "UNKNOWN";
    const message =
      json && !json.success && typeof json.error?.message === "string"
        ? json.error.message
        : "Unable to load published page.";
    throw new PublicPageError(code, message, resp.status, retryAfter);
  }

  return json.data;
}

/**
 * Anonymous GET /public/:workspaceSlug/:pageSlug — never sends cookies or auth.
 */
export async function fetchPublicPage(
  workspaceSlug: string,
  pageSlug: string,
): Promise<PublicPublishedPageDTO> {
  const resp = await fetch(publicApiEndpoint(workspaceSlug, pageSlug), {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
  });
  return parsePublicResponse(resp);
}

/**
 * Anonymous POST /public/:workspaceSlug/:pageSlug — submits password in body.
 */
export async function unlockPublicPage(
  workspaceSlug: string,
  pageSlug: string,
  password: string,
): Promise<PublicPublishedPageDTO> {
  const resp = await fetch(publicApiEndpoint(workspaceSlug, pageSlug), {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  return parsePublicResponse(resp);
}
