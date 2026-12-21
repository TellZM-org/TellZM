import type { EditionErrorReportingPort } from "../edition-types/error-reporting";

export const registerServerInstrumentation: EditionErrorReportingPort["registerServerInstrumentation"] =
  async () => {};

export const registerEdgeInstrumentation: EditionErrorReportingPort["registerEdgeInstrumentation"] =
  async () => {};

export const reportClientError: EditionErrorReportingPort["reportClientError"] = () => {};
