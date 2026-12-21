import type { EditionClientEventsPort } from "../edition-types/client-events";

export const notifyPlanLimitFromApi: EditionClientEventsPort["notifyPlanLimitFromApi"] = () => {};

export const closeLimitDialog: EditionClientEventsPort["closeLimitDialog"] = () => {};

export const acquisitionHeaderFromCookie: EditionClientEventsPort["acquisitionHeaderFromCookie"] = () => undefined;
