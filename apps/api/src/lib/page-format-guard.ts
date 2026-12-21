/**
 * Spec 079 T106: a browser tab opened before the single-document release
 * cannot overwrite a page.
 *
 * After the release and the conversion, the previous web app reads a converted
 * row as empty (a list as no items, a heading as "Untitled", a paragraph as an
 * empty editor) and its first edit would write that emptiness over the row.
 * The current web client declares the page format on every request
 * (`PAGE_FORMAT_HEADER`, sent by `apps/web/src/lib/api-client.ts`); a
 * browser (a signed-in person, or a guest-demo session) that does not is refused on every
 * route that writes a page's block rows from what the browser holds, with
 * `409 PAGE_CLIENT_OUTDATED` and a message asking for a reload. Nothing is
 * written.
 *
 * The guard enforces only while `PAGES_REQUIRE_DOC_CLIENT` is exactly "1"
 * (read per request, batch A fix round 1). Production deploys the API minutes
 * before the web, and until the new web is live every browser is one without
 * the header: set then, it refuses every browser's page edit for the whole web
 * rollout (nothing is damaged). Unset then, a tab of the previous web can have
 * an edit stored in the new format and read back as empty by that same tab
 * (T076 I1). Which of the two is the owner's decision (T081, T087, T110); the
 * variable is set before the conversion of the rows (T088) either way. Unset,
 * a header-less write is accepted as before.
 *
 * Callers that are not a browser are not asked for it: assistant tokens,
 * internal and other machine tokens. A guest-demo session is a browser and is
 * asked for it (T076 M3). Reads are never guarded.
 *
 * Used as a route-level `preHandler`, so a plugin's tenancy guard (which runs
 * before route-level handlers) still answers a stranger first.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { PAGE_CLIENT_OUTDATED, PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import { error } from "./response.js";

export const PAGE_CLIENT_OUTDATED_MESSAGE = "This page has been updated to a new format. Reload the page to keep editing.";

/** Whether the guard is on: `PAGES_REQUIRE_DOC_CLIENT` is exactly "1". */
export function pageFormatRequired(): boolean {
  return process.env["PAGES_REQUIRE_DOC_CLIENT"] === "1";
}

/**
 * Whether the caller is a browser: a signed-in person, or a guest-demo session (T076 M3). A demo session is
 * `authKind` "machine" (no second factor, no SSO), but it is the demo visitor's tab, running the web app like any
 * other; the current web client sends the header for it too.
 */
function isBrowser(request: FastifyRequest): boolean {
  return request.authKind === "clerk" || request.user?.isDemoUser === true;
}

/** Whether this request may write a page's blocks as far as the page format goes. */
export function declaresPageFormat(request: FastifyRequest): boolean {
  if (!pageFormatRequired()) return true;
  if (!isBrowser(request)) return true;
  return request.headers[PAGE_FORMAT_HEADER] === PAGE_FORMAT;
}

/** Route-level preHandler: refuses a block write from a browser running the previous web code. */
export async function requirePageFormat(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  if (declaresPageFormat(request)) return undefined;
  request.log.info({ route: request.routeOptions.url, method: request.method }, "page write refused: the browser runs web code from before the page format of spec 079");
  // An async hook that answers returns the reply, which ends the request here.
  return reply.status(409).send(error(PAGE_CLIENT_OUTDATED, PAGE_CLIENT_OUTDATED_MESSAGE));
}
