/**
 * Content may hold a file address as a path (`/uploads/…`). A reader outside the
 * web app (an assistant, a webhook, an export) needs the complete address.
 */
import { absoluteFileUrl, filePublicBaseUrl } from "./public-urls.js";

/** Only plain objects are entered: a Date or a Decimal has no own entries and would become {}. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, change)]));
}

/** A copy in which every value that is a file path is a complete address. */
export function withAbsoluteFileUrls<T>(value: T): T {
  return mapStrings(value, absoluteFileUrl) as T;
}

/**
 * The way back, for what an assistant sends: it read complete addresses, and
 * writing them into content would tie the content to today's domain.
 */
export function withFilePaths<T>(value: T): T {
  const base = filePublicBaseUrl();
  return mapStrings(value, (text) =>
    text.startsWith(`${base}/uploads/`) || text.startsWith(`${base}/thumbnails/`) ? text.slice(base.length) : text,
  ) as T;
}
