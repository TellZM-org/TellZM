/**
 * What works only after the administrator has set it up (spec 081 T076, FR-016), and which
 * settings are still missing. null = it works. Only services whose settings the code reads.
 */
import { mailNeeds } from "../services/mail/transport.js";
import { googleSheetsConfig } from "../services/google-sheets/config.js";
import { error } from "./response.js";

function googleSheetsNeeds(): string | null {
  const missing = [
    googleSheetsConfig.enabled ? null : "GOOGLE_SHEETS_ENABLED=true",
    googleSheetsConfig.clientId ? null : "GOOGLE_CLIENT_ID",
    googleSheetsConfig.clientSecret ? null : "GOOGLE_CLIENT_SECRET",
  ].filter((name) => name !== null);
  return missing.length > 0 ? missing.join(", ") : null;
}

export function optionalServiceNeeds(): { mail: string | null; googleSheets: string | null } {
  return { mail: mailNeeds(), googleSheets: googleSheetsNeeds() };
}

/** For a route that cannot do its work without the service: the body of a 409, or null to go on. */
export function notConfigured(service: keyof ReturnType<typeof optionalServiceNeeds>, name: string) {
  const needs = optionalServiceNeeds()[service];
  return needs === null ? null : error("SERVICE_NOT_CONFIGURED", `${name} is not set up on this installation`, { service, needs });
}
