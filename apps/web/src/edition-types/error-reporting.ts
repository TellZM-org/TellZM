export type EditionErrorReportingPort = {
  registerServerInstrumentation: () => Promise<void>;
  registerEdgeInstrumentation: () => Promise<void>;
  reportClientError: (error: unknown) => void;
};
