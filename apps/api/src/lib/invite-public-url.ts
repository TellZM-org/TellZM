import { appUrl } from "./public-urls.js";
import { getPort } from "../edition/registry.js";

/** Emailed invite page; the secret token is the last path segment (never logged server-side). */
export function buildInvitePageUrl(token: string): string {
  return `${appUrl()}/invite/${token}`;
}

/** Returned once at create/resend in the community edition only. */
export function exposeInviteUrlForEdition(token: string): string | undefined {
  if (!getPort("auth").localAccounts) return undefined;
  return buildInvitePageUrl(token);
}
