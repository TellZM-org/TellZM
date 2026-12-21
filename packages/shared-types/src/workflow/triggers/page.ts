import { z } from "zod";
import { configField, defineTrigger } from "../define.js";
import { IdSchema, surface } from "./common.js";

// Page triggers (contracts/catalogue.md "Other triggers"). Item: page.
//
// The page is `item.id`, so the filter compares it. Values are under `page.*`.

const pageSurface = surface([{ path: "page.*", label: "Page value", kind: "text" }]);

export const pagePublished = defineTrigger({
  type: "page.published",
  label: "Page published",
  category: "page",
  itemKind: "page",
  configSchema: z.object({ pageId: IdSchema.optional() }),
  configFields: [configField("pageId", "Page", "page", false)],
  ...pageSurface,
  matches: (config, event) => config.pageId === undefined || event.item.id === config.pageId,
  describe: (config) =>
    config.pageId === undefined ? "When a page is published" : "When a chosen page is published",
  firesFrom: ["page publishing"],
});

export const pageUpdated = defineTrigger({
  type: "page.updated",
  label: "Page updated",
  category: "page",
  itemKind: "page",
  configSchema: z.object({ pageId: IdSchema.optional() }),
  configFields: [configField("pageId", "Page", "page", false)],
  ...pageSurface,
  matches: (config, event) => config.pageId === undefined || event.item.id === config.pageId,
  describe: (config) =>
    config.pageId === undefined ? "When a page is updated" : "When a chosen page is updated",
  // Debounced to once per 5 minutes per page for the spec 079 projection.
  firesFrom: ["page writes", "the spec 079 page projection (debounced to 5 minutes per page)"],
});
