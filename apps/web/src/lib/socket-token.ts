import { getStoredDemoToken } from "./api-client";
import { tokenSubject } from "./token-subject";

/**
 * The token the live connection sends (spec 079 T070). Someone signed in to
 * Clerk (`getClerkToken` given): their Clerk token, or `null` when Clerk gives
 * none — never a stored demo token, which may be a stale one (fix round 1 of
 * phase 13). Nobody signed in (`getClerkToken` null): a stored demo token as
 * `demo:<token>`, which the server accepts only where demo sockets are
 * switched on (DEMO_COMPANION_ENABLED=1, UAT). `null` means no socket.
 *
 * `person` (T101): the Clerk user the socket was made for. A token for anyone
 * else (another person signed in before the socket was made again) is not
 * sent: a live page sends nothing of one person on another's sign-in.
 */
export async function socketAuthToken(
  getClerkToken: (() => Promise<string | null>) | null,
  person?: string,
): Promise<string | null> {
  if (getClerkToken) {
    try {
      const token = (await getClerkToken()) || null;
      if (token !== null && person !== undefined && tokenSubject(token) !== person) return null;
      return token;
    } catch {
      return null;
    }
  }
  const demo = getStoredDemoToken();
  return demo ? `demo:${demo}` : null;
}

/** Whether a token from socketAuthToken is a demo session's. */
export function isDemoSocketToken(token: string | null): boolean {
  return token !== null && token.startsWith("demo:");
}
