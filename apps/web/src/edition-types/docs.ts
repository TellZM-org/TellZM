import type { DocSection } from "../../content/docs/manifest";

/** The first part of /docs: what it says depends on how one gets an account (spec 081 T111). */
export type DocsHelpSection = DocSection;

/** What stands in the pages as `{{docs.<name>}}`. */
export type DocsTexts = {
  appUrl: string;
  /** The address of the app without `https://`. */
  appHost: string;
  apiUrl: string;
  /** What people paste into their assistant. */
  mcpUrl: string;
  /** The same without `https://`. */
  mcpHost: string;
  /** What programs that speak MCP connect to. */
  mcpEndpoint: string;
  mcpMetadataUrl: string;
  /** Stands before "Workspace MCP Access" in help/connecting-an-assistant.md. */
  planCondition: string;
};
