/** Why a connection to another server failed, in words a person can act on. */
const WORDS: Record<string, string> = {
  ENOTFOUND: "No server with this name was found",
  EAI_AGAIN: "The name of the server could not be looked up",
  ECONNREFUSED: "The server refused the connection",
  ECONNRESET: "The server closed the connection",
  ETIMEDOUT: "The server did not respond in time",
  UND_ERR_CONNECT_TIMEOUT: "The server did not respond in time",
  CERT_HAS_EXPIRED: "The server's certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "The server's certificate is not trusted",
  SELF_SIGNED_CERT_IN_CHAIN: "The server's certificate is not trusted",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The server's certificate is not trusted",
  ERR_TLS_CERT_ALTNAME_INVALID: "The server's certificate is for another name",
};

/**
 * Null for an error that is not a known network failure. Node's `fetch` says
 * only "fetch failed" and keeps the reason in `cause`. The result never holds
 * an address: the error's own text may name one inside the network.
 */
export function networkFailure(err: unknown): string | null {
  for (let e = err; e instanceof Error; e = e.cause) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code === "string" && WORDS[code]) return WORDS[code];
  }
  return err instanceof TypeError && err.message === "fetch failed" ? "The server could not be reached" : null;
}
