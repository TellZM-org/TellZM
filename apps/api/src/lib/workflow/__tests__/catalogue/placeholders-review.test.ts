import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// Cases added after the independent review of brief 01 (delta 01b).

describe("placeholders: escape modes", () => {
  it("json outside a string inserts the value as a whole JSON string literal", () => {
    // `{{x}}` alone is not inside a JSON string, so the value comes out quoted.
    expect(workflowV2.renderTemplate("{{x}}", { x: 'a"b\\c\nd' }, { escape: "json" })).toBe('"a\\"b\\\\c\\nd"');
  });

  it("json inside a string escapes quotes, backslashes and newlines as string content", () => {
    const rendered = workflowV2.renderTemplate('"{{x}}"', { x: 'a"b\\c\nd' }, { escape: "json" });
    expect(rendered).toBe('"a\\"b\\\\c\\nd"');
    expect(JSON.parse(rendered)).toBe('a"b\\c\nd');
  });

  it("html escapes markup", () => {
    expect(workflowV2.renderTemplate("{{x}}", { x: "<b>&</b>" }, { escape: "html" })).toBe("&lt;b&gt;&amp;&lt;/b&gt;");
  });

  it("none, the default, leaves the value as it is", () => {
    expect(workflowV2.renderTemplate("{{x}}", { x: "<b>" })).toBe("<b>");
    expect(workflowV2.renderTemplate("{{x}}", { x: "<b>" }, { escape: "none" })).toBe("<b>");
  });
});

describe("placeholders: dates", () => {
  it("a Date renders in the given zone as YYYY-MM-DD HH:mm", () => {
    const values = { due: new Date("2026-12-16T23:30:00Z") };
    expect(workflowV2.renderTemplate("{{due}}", values, { timeZone: "Asia/Riyadh" })).toBe("2026-12-17 02:30");
    expect(workflowV2.renderTemplate("{{due}}", values, { timeZone: "UTC" })).toBe("2026-12-16 23:30");
  });

  it("a string that looks like an ISO date-time is rendered unchanged (only Date objects are re-formatted)", () => {
    expect(
      workflowV2.renderTemplate("{{title}}", { title: "2026-12-17T21:30:00Z" }, { timeZone: "Asia/Riyadh" }),
    ).toBe("2026-12-17T21:30:00Z");
    expect(
      workflowV2.renderTemplate("{{title}}", { title: "2026-12-17T21:30:00-05:00" }, { timeZone: "Asia/Riyadh" }),
    ).toBe("2026-12-17T21:30:00-05:00");
  });

  it("a date-only string is left unchanged", () => {
    expect(workflowV2.renderTemplate("{{d}}", { d: "2026-12-20" }, { timeZone: "Asia/Riyadh" })).toBe("2026-12-20");
  });
});

describe("placeholders: paths with indices and quoted keys", () => {
  const values = {
    webhook: { body: { items: [{ name: "Ana" }, { name: "Ben" }], "first name": "Chris" } },
  };

  it("resolves an array index", () => {
    expect(workflowV2.renderTemplate("{{webhook.body.items[0].name}}", values)).toBe("Ana");
    expect(workflowV2.renderTemplate("{{webhook.body.items[1].name}}", values)).toBe("Ben");
  });

  it("resolves a quoted key with a space", () => {
    expect(workflowV2.renderTemplate('{{webhook.body["first name"]}}', values)).toBe("Chris");
    expect(workflowV2.renderTemplate("{{webhook.body['first name']}}", values)).toBe("Chris");
  });

  it("parses indices and quoted keys into segments", () => {
    expect(workflowV2.parsePath("webhook.body.items[0].name")).not.toBeNull();
    expect(workflowV2.parsePath('webhook.body["first name"]')).not.toBeNull();
    expect(workflowV2.parsePath("webhook..body")).toBeNull();
  });

  it("validates against a wildcard offer and reports an unoffered path", () => {
    expect(workflowV2.validateTemplate("{{webhook.body.items[0].name}}", ["webhook.body.*"])).toEqual({ ok: true });
    expect(workflowV2.validateTemplate('{{webhook.body["first name"]}}', ["webhook.body.*"])).toEqual({ ok: true });
    const result = workflowV2.validateTemplate("{{task.title}}", ["webhook.body.*"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.unknown).toContain("{{task.title}}");
  });
});
