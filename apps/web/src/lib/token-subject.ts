/**
 * The person a session token is for: the `sub` claim of a JWT (Clerk's
 * session token carries the user id there, the same id `useAuth().userId`
 * gives). Only read, never verified: it tells this tab whose credentials a
 * request would carry, so work kept for one person is not sent as another
 * (spec 079, T101). Null for anything that is not a JWT with a string `sub`.
 *
 * Dependency-free: the API client and the socket use it.
 */
export function tokenSubject(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const segment = parts[1] ?? "";
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof payload !== "object" || payload === null || Array.isArray(payload) || !("sub" in payload)) return null;
    const sub: unknown = payload.sub;
    return typeof sub === "string" && sub !== "" ? sub : null;
  } catch {
    return null;
  }
}

/**
 * Whether a token stands for `owner`, as the session owner names people
 * (`session-owner.ts`): a demo session as `demo:<token>`, anyone else by the
 * subject of their session token.
 */
export function tokenIsFor(token: string, owner: string): boolean {
  if (token.startsWith("demo:")) return token === owner;
  return tokenSubject(token) === owner;
}
