/**
 * The address of the API, in one place.
 *
 * A build for one known server has complete addresses. A build that must run on
 * any domain has `/api` and `/`: the proxy in front of it sends `/api/…`,
 * `/socket.io`, `/uploads` and `/thumbnails` to the API.
 *
 * NEXT_PUBLIC_* names must be written out in full here: the build replaces the
 * text `process.env["NEXT_PUBLIC_…"]`, and a browser has no other way to know
 * the value.
 */

/** What browser code puts in front of an API path. */
export const API_URL = process.env["NEXT_PUBLIC_API_URL"]?.trim() || "http://localhost:4000";

const SOCKET_URL = process.env["NEXT_PUBLIC_SOCKET_URL"]?.trim() || API_URL;

const isPath = (address: string): boolean => address.startsWith("/");
const withoutEndSlash = (address: string): string => address.replace(/\/+$/, "");

/** True when app and API share one address, whatever it is. */
export const SAME_ORIGIN_API = isPath(API_URL);

/** For code that runs on the server, where a path has no host. */
export function serverApiUrl(): string {
  const internal = process.env["API_INTERNAL_URL"]?.trim();
  if (internal) return withoutEndSlash(internal);
  if (SAME_ORIGIN_API) {
    throw new Error(
      `API_INTERNAL_URL is not set. This build reaches the API under ${API_URL}; the web server needs the address of the API inside the installation, for example http://api:4000.`,
    );
  }
  return withoutEndSlash(API_URL);
}

/** The complete address, for text a person copies (webhooks, curl, assistants). */
export function absoluteApiUrl(): string {
  if (!SAME_ORIGIN_API) return withoutEndSlash(API_URL);
  const origin = typeof window === "undefined" ? (process.env["APP_URL"]?.trim() ?? "") : window.location.origin;
  return `${withoutEndSlash(origin)}${API_URL}`;
}

/** Address for socket.io; undefined means the page's own. */
export function socketUrl(): string | undefined {
  return isPath(SOCKET_URL) ? undefined : SOCKET_URL;
}

/** Address of an uploaded file or a thumbnail. The API serves both outside `/api`. */
export function mediaUrl(address: string): string {
  return isPath(address) && !SAME_ORIGIN_API ? `${withoutEndSlash(API_URL)}${address}` : address;
}
