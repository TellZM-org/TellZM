/**
 * Parses an `application/x-www-form-urlencoded` body into a flat
 * `Record<string, string>` (last-key-wins on duplicate keys).
 *
 * This is the exact parsing behavior `apps/api/src/index.ts` registers on
 * the production Fastify instance for `application/x-www-form-urlencoded`
 * (covers the OAuth token/revoke endpoints per RFC 6749 §3.2/§4.1.3, and the
 * SAML ACS route — the IdP POSTs `SAMLResponse` the same way). It is
 * deliberately NOT `@fastify/formbody`'s default parser (`fast-querystring`),
 * which represents duplicate keys as `string[]` instead of last-wins string;
 * production's shape is what every route handler that reads `request.body`
 * off a urlencoded POST actually receives.
 *
 * Exported so the SAML route test can register the identical parser on its
 * own standalone Fastify instance instead of drifting from production by
 * using a different library. See `routes/__tests__/saml.route.test.ts`.
 */
export function parseUrlEncodedForm(body: string): Record<string, string> {
  const params = new URLSearchParams(body);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}
