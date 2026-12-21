/**
 * Spec 079, R-B14 (T074): the Markdown the page read tools return is text. Their
 * descriptions say it is not safe to set as HTML, so an assistant that shows it
 * escapes it or renders it with a Markdown renderer that escapes HTML.
 */
import { describe, expect, it } from "vitest";
import { getPageTools } from "../tools/pages.tools.js";

describe("page read tools: Markdown is text (R-B14)", () => {
  it.each(["get_page", "get_page_blocks", "get_block_by_index"])("%s says its Markdown is not safe to set as HTML", (name) => {
    const tool = getPageTools().find((candidate) => candidate.name === name);
    expect(tool).toBeDefined();
    expect(tool?.description).toContain("not safe to set as HTML");
  });
});
