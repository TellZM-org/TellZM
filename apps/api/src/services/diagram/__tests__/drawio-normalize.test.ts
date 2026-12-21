/**
 * drawio stores each <diagram> body either as raw <mxGraphModel> XML
 * (compressXml:false) or as a base64 raw-deflate blob (compressed). The MCP
 * tools and the editor must always see the readable, uncompressed form, and
 * nothing should be stored compressed. `normalizeDrawioXml` decompresses any
 * compressed <diagram> body and is a no-op on already-raw XML.
 */
import { describe, it, expect } from "vitest";
import zlib from "node:zlib";
import { normalizeDrawioXml } from "../drawio.service.js";

// Reproduce drawio's compression: base64( deflateRaw( encodeURIComponent(xml) ) ).
function compressDiagramBody(inner: string): string {
  return zlib.deflateRawSync(Buffer.from(encodeURIComponent(inner), "utf8")).toString("base64");
}

const MODEL =
  '<mxGraphModel dx="1"><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Hello" vertex="1"/></root></mxGraphModel>';

describe("normalizeDrawioXml", () => {
  it("leaves an already-uncompressed diagram unchanged (idempotent)", () => {
    const xml = `<mxfile><diagram id="d" name="P1">${MODEL}</diagram></mxfile>`;
    expect(normalizeDrawioXml(xml)).toBe(xml);
  });

  it("decompresses a compressed <diagram> body to raw mxGraphModel", () => {
    const blob = compressDiagramBody(MODEL);
    const xml = `<mxfile><diagram id="d" name="P1">${blob}</diagram></mxfile>`;
    const out = normalizeDrawioXml(xml);
    expect(out).toContain("<mxGraphModel");
    expect(out).toContain('value="Hello"');
    expect(out).not.toContain(blob); // the compressed blob is gone
    expect(normalizeDrawioXml(out)).toBe(out); // decompressing again is a no-op
  });

  it("handles multiple diagrams with mixed compressed/raw bodies", () => {
    const xml =
      `<mxfile><diagram id="a" name="A">${compressDiagramBody(MODEL)}</diagram>` +
      `<diagram id="b" name="B">${MODEL}</diagram></mxfile>`;
    const out = normalizeDrawioXml(xml);
    expect((out.match(/<mxGraphModel/g) ?? []).length).toBe(2);
    expect(out).toContain('id="a"');
    expect(out).toContain('id="b"');
  });

  it("leaves an undecodable body untouched and never throws", () => {
    const xml = `<mxfile><diagram id="d">not a valid blob @@@</diagram></mxfile>`;
    expect(() => normalizeDrawioXml(xml)).not.toThrow();
    expect(normalizeDrawioXml(xml)).toBe(xml);
  });

  it("passes a bare mxGraphModel (no <diagram> wrapper) through unchanged", () => {
    expect(normalizeDrawioXml(MODEL)).toBe(MODEL);
  });

  it("leaves an empty <diagram> body alone", () => {
    const xml = `<mxfile><diagram id="d" name="P1"></diagram></mxfile>`;
    expect(normalizeDrawioXml(xml)).toBe(xml);
  });
});
