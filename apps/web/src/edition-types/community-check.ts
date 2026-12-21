import type { EditionAuthPort } from "../edition-types/auth";
import type { EditionAuthProviderPort } from "../edition-types/auth-provider";
import type { EditionAuthServerPort } from "../edition-types/auth-server";
import type { EditionClientEventsPort } from "../edition-types/client-events";
import type { EditionErrorReportingPort } from "../edition-types/error-reporting";
import type { EditionHomePort } from "../edition-types/home";
import type { EditionLimitDialogPort } from "../edition-types/limit-dialog";
import type { EditionNavPort } from "../edition-types/nav";
import type { EditionShellPort } from "../edition-types/shell";
import type { EditionSitePort } from "../edition-types/site";
import type { EditionVisitCapturePort } from "../edition-types/visit-capture";
import * as auth from "../edition/auth";
import * as authProvider from "../edition/auth-provider";
import * as authServer from "../edition/auth-server";
import * as clientEvents from "../edition/client-events";
import * as errorReporting from "../edition/error-reporting";
import * as home from "../edition/home";
import * as limitDialog from "../edition/limit-dialog";
import * as nav from "../edition/nav";
import * as shell from "../edition/shell";
import * as site from "../edition/site";
import * as visitCapture from "../edition/visit-capture";

/** Checked by tsc only: the community modules satisfy the types of src/edition-types. */
export const communityEdition: {
  auth: EditionAuthPort;
  authProvider: EditionAuthProviderPort;
  authServer: EditionAuthServerPort;
  clientEvents: EditionClientEventsPort;
  errorReporting: EditionErrorReportingPort;
  home: EditionHomePort;
  limitDialog: EditionLimitDialogPort;
  nav: EditionNavPort;
  shell: EditionShellPort;
  site: EditionSitePort;
  visitCapture: EditionVisitCapturePort;
} = { auth, authProvider, authServer, clientEvents, errorReporting, home, limitDialog, nav, shell, site, visitCapture };
