/** What the API client and uploads tell the edition. No components here: these files load on every page. */
export type EditionClientEventsPort = {
  /** A request was refused for a plan limit. The refusal itself is still thrown as an ordinary error. */
  notifyPlanLimitFromApi: (code: string, message: string, details?: unknown) => void;
  closeLimitDialog: () => void;
  /** The value of the acquisition header, from the visitor's cookie; undefined sends none. */
  acquisitionHeaderFromCookie: (cookieHeader: string) => string | undefined;
};
