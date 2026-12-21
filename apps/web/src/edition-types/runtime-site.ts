/** Settings the browser needs that can differ between two starts of one build. */
export type RuntimeConfig = {
  /** Where the diagram editor is served; null = not set up. */
  drawioOrigin: string | null;
  publicUrl: string | null;
  /** The address people give to their assistant. */
  mcpUrl: string | null;
  mailAvailable: boolean;
  version: string | null;
  /** Where the source code of the running version is. */
  sourceUrl: string;
};

export type RuntimeSite = {
  /** True: pages load /runtime-config.js first. False: the values of the build are right. */
  fromServer: boolean;
  defaults: () => Omit<RuntimeConfig, "sourceUrl">;
};
