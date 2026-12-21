/**
 * Address to key per-client limits on.
 *
 * On the production hosting platform the API sits behind edge proxies, so
 * the proxy-derived request.ip (trustProxy) is an EDGE NODE address shared
 * by many visitors, not the visitor's own address. The platform documents
 * a request header (X-Real-IP) as carrying the visitor's address.
 * CLIENT_IP_HEADER names that header and must be set only where the platform
 * is proven to overwrite a value the visitor sent (checked on each deploy,
 * specs/078 quickstart §0) — otherwise it is forgeable. The header is trusted only
 * when it holds a single, syntactically valid IP; in every other case
 * (variable unset, header missing or array-valued, value not an IP) we fall
 * back to request.ip.
 */
import { isIP } from "node:net";

/**
 * The part of a request this helper reads. A structural type, so key
 * generators and tests can pass a plain object without a cast; a real
 * FastifyRequest satisfies it.
 */
export type AddressSource = {
  headers: Record<string, string | string[] | undefined>;
  ip: string;
};

export function clientAddress(request: AddressSource): string {
  // Read at call time so tests can set/clear the variable per case.
  const headerName = process.env["CLIENT_IP_HEADER"]?.trim().toLowerCase();
  if (headerName) {
    const value = request.headers[headerName];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (isIP(trimmed) !== 0) {
        return trimmed;
      }
    }
  }
  return request.ip || "0.0.0.0";
}
