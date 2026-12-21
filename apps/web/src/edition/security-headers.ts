import type { CspExtras } from "../edition-types/security-headers";

/** No outside service. */
export function cspExtras(): CspExtras {
  return {
    defaultApiOrigin: null,
    signInOrigins: [],
    signInImages: [],
    signInTelemetry: [],
    reportOrigin: null,
    reportUri: null,
  };
}
