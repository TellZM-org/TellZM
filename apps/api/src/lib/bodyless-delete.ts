import type { FastifyRequest } from "fastify";

/**
 * An `onRequest` hook. Many clients, the web app among them, name JSON as the type of every request, also of a DELETE
 * that has no body. Fastify 5 answers that with 400; Fastify 4 let it through, and existing clients depend on it.
 */
export async function acceptBodylessDelete(request: FastifyRequest): Promise<void> {
  if (request.method !== "DELETE") return;
  const { headers } = request.raw;
  if (headers["transfer-encoding"] !== undefined || Number(headers["content-length"] ?? 0) !== 0) return;
  delete headers["content-type"];
}
