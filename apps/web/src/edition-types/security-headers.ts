/** Outside services an edition's pages use, for the content-security header. */
export type CspExtras = {
  defaultApiOrigin: string | null;
  /** Sign-in service: its pages and scripts. */
  signInOrigins: string[];
  signInImages: string[];
  signInTelemetry: string[];
  /** Error reports. */
  reportOrigin: string | null;
  reportUri: string | null;
};
