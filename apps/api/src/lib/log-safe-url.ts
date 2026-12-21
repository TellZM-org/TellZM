/** What a request leaves in the log: its address without the secrets in it, and none of its headers. */
import type { FastifyReply, FastifyRequest } from "fastify";

const HIDDEN = "[hidden]";

/** The addresses whose next part opens something by itself: whoever reads it in a log could use it. */
const SECRET_AFTER =
  /\/(invites|forms\/public|forms\/views|v|data-apis|formula-apis|webhooks\/inbound|exports(?=\/[^/]+\/download))\/[^/?#]+/gi;

function maskPathSegment(pathname: string): string {
  return pathname.replace(SECRET_AFTER, `/$1/${HIDDEN}`);
}

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "code",
  "state",
  "access_token",
  "refresh_token",
  "id_token",
]);

function maskQuery(search: string): string {
  if (!search || search === "?") return search;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  let changed = false;
  for (const key of [...params.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      params.set(key, HIDDEN);
      changed = true;
    }
  }
  if (!changed) return search;
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** The address of a request with its secrets replaced. */
export function safeUrlForLog(rawUrl: string): string {
  const qIndex = rawUrl.indexOf("?");
  const pathPart = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const queryPart = qIndex === -1 ? "" : rawUrl.slice(qIndex);
  return `${maskPathSegment(pathPart)}${maskQuery(queryPart)}`;
}

/**
 * The answer Fastify gives itself to an unknown address. Its own handler writes the whole address
 * into the log a second time, as the message.
 */
export function answerUnknownRoute(request: FastifyRequest, reply: FastifyReply) {
  const message = `Route ${request.method}:${safeUrlForLog(request.url)} not found`;
  request.log.info(message);
  return reply.code(404).send({ message, error: "Not Found", statusCode: 404 });
}

/** The fields Fastify logs itself. Not pino's own serializer: that one adds the headers, so every session cookie. */
export function requestForLog(request: FastifyRequest) {
  return {
    method: request.method,
    url: safeUrlForLog(request.url),
    hostname: request.hostname,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
