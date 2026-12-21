import type { ICredentialDataDecryptedObject } from "n8n-workflow";

/**
 * Every address of one TellZM, from the one address a person knows. The cloud has a host for each
 * part; a self-hosted TellZM has one host. The hidden OAuth fields of the credential need the same
 * rule as n8n expressions: `credentialExpressions` in the credential file, held equal by a test.
 */
export const CLOUD_ADDRESS = "https://tellzm.com";

export type TellzmEndpoints = {
  authUrl: string;
  accessTokenUrl: string;
  resource: string;
  /** REST and the assistant endpoint. n8n sends the token only to the host that issued it. */
  apiBase: string;
};

export const CLOUD_ENDPOINTS: TellzmEndpoints = {
  authUrl: "https://tellzm.com/oauth/authorize",
  accessTokenUrl: "https://api.tellzm.com/oauth/token",
  resource: "https://mcp.tellzm.com/",
  apiBase: "https://api.tellzm.com",
};

const trimSlashes = (value: string): string => value.trim().replace(/\/+$/, "");

/** Loopback and private addresses, and names that do not exist in the public internet. */
function isPrivateHost(hostname: string): boolean {
  if (hostname === "[::1]" || /\.(?:local|lan|internal|home\.arpa)$/.test(hostname)) return true;
  if (!/[.:]/.test(hostname)) return true; // localhost, a container name
  return /^(?:127|10)\.\d+\.\d+\.\d+$|^192\.168\.\d+\.\d+$|^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(hostname);
}

function parseHttpAddress(raw: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${what} must be a full address such as https://tellzm.example.com`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname))) {
    throw new Error(`${what} must start with https:// (http:// works only for localhost and private addresses)`);
  }
  return url;
}

/** `address` is missing in a credential that was saved before the field existed: that is the cloud. */
export function endpointsFor(address: unknown): TellzmEndpoints {
  const raw = trimSlashes(typeof address === "string" ? address : "") || CLOUD_ADDRESS;
  if (raw === CLOUD_ADDRESS) return CLOUD_ENDPOINTS;
  const url = parseHttpAddress(raw, "The TellZM address");
  if (url.pathname !== "/" || url.search || url.hash || url.username) {
    throw new Error("The TellZM address must be only the address itself, such as https://tellzm.example.com");
  }
  return {
    authUrl: `${url.origin}/oauth/authorize`,
    accessTokenUrl: `${url.origin}/api/oauth/token`,
    resource: `${url.origin}/mcp`,
    apiBase: `${url.origin}/api`,
  };
}

/**
 * The address for one request. A caller may give a full address; the token goes only to the host of
 * this credential, so another host is refused.
 */
export function requestUrl(credential: ICredentialDataDecryptedObject, path: string, envBase?: string): string {
  const base = trimSlashes(envBase ?? "") || endpointsFor(credential["tellzmAddress"]).apiBase;
  const full = /^https?:/i.test(path) ? path : `${base}${path.startsWith("/") ? "" : "/"}${path}`;
  const url = parseHttpAddress(full, "The address of a request");
  if (url.origin !== new URL(base).origin) {
    throw new Error("This address is not on the TellZM of this credential, so the sign-in is not sent there");
  }
  return full;
}

/** For n8n's requestOAuth2: it follows redirects by default and would take the token along. */
export const NO_REDIRECT = { followRedirect: false, followAllRedirects: false } as const;
