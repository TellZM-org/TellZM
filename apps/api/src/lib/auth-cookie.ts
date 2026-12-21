import type { FastifyReply, FastifyRequest } from "fastify";
import { appUrl } from "./public-urls.js";

const MAX_AGE_SECONDS = 90 * 24 * 60 * 60; // the longest life of a session; the database decides earlier ends

/** Only a trial on one's own machine may do without HTTPS. */
function isLocalHttp(): boolean {
  const { protocol, hostname } = new URL(appUrl());
  return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");
}

/**
 * `__Host-` makes the browser refuse this cookie from any other host, a subdomain included. So never
 * accept the plain name on HTTPS: a page on a sister address could plant a session of its own.
 */
export function sessionCookieName(): string {
  return isLocalHttp() ? "tellzm_session" : "__Host-tellzm_session";
}

/** The session token, or null when the cookie is missing, malformed or sent twice. */
export function readSessionCookie(request: Pick<FastifyRequest, "headers">): string | null {
  const name = sessionCookieName();
  const values = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  const [value] = values;
  return values.length === 1 && value !== undefined && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function write(reply: FastifyReply, value: string, maxAge: number): void {
  const secure = isLocalHttp() ? "" : "; Secure";
  void reply.header(
    "Set-Cookie",
    `${sessionCookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
  );
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  write(reply, token, MAX_AGE_SECONDS);
}

export function clearSessionCookie(reply: FastifyReply): void {
  write(reply, "", 0);
}

export type OriginRefusal = { status: 403 | 415; code: string; message: string };

/** For every route that reads or sets the cookie: null when the request comes from our own pages. */
export function refuseOtherOrigin(request: Pick<FastifyRequest, "headers">): OriginRefusal | null {
  if (request.headers.origin !== new URL(appUrl()).origin) {
    return { status: 403, code: "AUTH_WRONG_ORIGIN", message: "This request did not come from the app." };
  }
  const type = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "Expected application/json." };
  }
  return null;
}
