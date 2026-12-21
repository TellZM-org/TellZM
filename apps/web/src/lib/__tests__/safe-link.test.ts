/**
 * Stored addresses become links or navigations only when they are safe:
 * http, https, mailto, tel and same-origin paths with exactly one leading
 * slash. Attachments may also be `blob:` and non-markup `data:` addresses.
 */
import { describe, expect, it } from "vitest";
import { safeAttachmentHref, safeLinkHref } from "../public-page";

const LINKS: Array<[unknown, string | null]> = [
  ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
  ["http://example.com", "http://example.com/"],
  ["  https://example.com/x  ", "https://example.com/x"],
  ["HTTPS://EXAMPLE.COM/Up", "https://example.com/Up"],
  ["mailto:hello@tellzm.com", "mailto:hello@tellzm.com"],
  ["tel:+966500000000", "tel:+966500000000"],
  ["/acme/pages/p1", "/acme/pages/p1"],
  ["/uploads/a.png?x=1", "/uploads/a.png?x=1"],
  ["javascript:alert(1)", null],
  [" JaVaScRiPt:alert(1)", null],
  ["java\tscript:alert(1)", null],
  ["java\nscript:alert(1)", null],
  ["vbscript:msgbox(1)", null],
  ["data:text/html,<script>alert(1)</script>", null],
  ["data:image/png;base64,AAAA", null],
  ["blob:https://tellzm.com/0c0d", null],
  ["file:///etc/passwd", null],
  ["//evil.example/x", null],
  ["/\\evil.example/x", null],
  ["\\\\evil.example/x", null],
  ["example.com", null],
  ["www.example.com/page", null],
  ["relative/path", null],
  ["#top", null],
  ["", null],
  ["   ", null],
  [null, null],
  [undefined, null],
  [42, null],
  [{ url: "https://example.com" }, null],
];

const ATTACHMENTS: Array<[unknown, string | null]> = [
  ["https://cdn.example.com/f.pdf", "https://cdn.example.com/f.pdf"],
  ["/uploads/f.pdf", "/uploads/f.pdf"],
  ["blob:https://tellzm.com/0c0d-11", "blob:https://tellzm.com/0c0d-11"],
  ["data:image/png;base64,AAAA", "data:image/png;base64,AAAA"],
  ["data:application/pdf;base64,JVBE", "data:application/pdf;base64,JVBE"],
  ["data:,hello", "data:,hello"],
  // Office files (M13): their subtypes contain "openxml" and "xml" but are not markup.
  [
    "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsD",
    "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsD",
  ],
  [
    "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsD",
    "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsD",
  ],
  [
    "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,UEsD",
    "data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,UEsD",
  ],
  ["data:text/plain;charset=utf-8,hi", "data:text/plain;charset=utf-8,hi"],
  ["data:application/zip;base64,UEsD", "data:application/zip;base64,UEsD"],
  ["data:Text/HTML;charset=utf-8,<b>x</b>", null],
  ["data:application/XHTML+xml;charset=utf-8,<x/>", null],
  ["data:image/SVG+XML;base64,PHN2Zz4=", null],
  ["data:Text/XML;charset=utf-8,<x/>", null],
  ["data:application/XSLT+xml,<x/>", null],
  ["data:text/XSL;charset=utf-8,<x/>", null],
  ["data:application/rss+xml,<x/>", null],
  ["data:texthtml,<b>x</b>", null],
  ["data:text/,x", null],
  ["data:/html,x", null],
  ["data:text/html,<script>alert(1)</script>", null],
  ["DATA:TEXT/HTML;base64,PHNjcmlwdD4=", null],
  ["data:image/svg+xml;base64,PHN2Zz4=", null],
  ["data:application/xhtml+xml,<x/>", null],
  ["data:text/xml,<x/>", null],
  ["data:application/xml,<x/>", null],
  ["data:text/xsl,<x/>", null],
  ["javascript:alert(1)", null],
  ["//evil.example/x", null],
  ["example.com/f.pdf", null],
  [null, null],
];

describe("safeLinkHref", () => {
  it.each(LINKS)("%j -> %j", (raw, expected) => {
    expect(safeLinkHref(raw)).toBe(expected);
  });
});

describe("safeAttachmentHref", () => {
  it.each(ATTACHMENTS)("%j -> %j", (raw, expected) => {
    expect(safeAttachmentHref(raw)).toBe(expected);
  });
});
