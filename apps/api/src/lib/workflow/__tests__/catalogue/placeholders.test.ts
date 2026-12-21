import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

const NOW = new Date("2026-12-17T10:00:00Z");

describe("parseTemplate", () => {
  it("splits text and paths", () => {
    expect(workflowV2.parseTemplate("Hi {{task.title}}!")).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "path", raw: "{{task.title}}", path: "task.title" },
      { kind: "text", text: "!" },
    ]);
  });

  it("reads a custom field path", () => {
    expect(workflowV2.parseTemplate("{{task.customFields.clx9-a}}")).toEqual([
      { kind: "path", raw: "{{task.customFields.clx9-a}}", path: "task.customFields.clx9-a" },
    ]);
  });

  it("reads date expressions, weeks as days", () => {
    expect(workflowV2.parseTemplate("{{today}}")[0]).toEqual({
      kind: "date",
      raw: "{{today}}",
      expression: { amount: 0, unit: "d" },
    });
    expect(workflowV2.parseTemplate("{{today + 7d}}")[0]).toMatchObject({ kind: "date", expression: { amount: 7, unit: "d" } });
    expect(workflowV2.parseTemplate("{{today - 2w}}")[0]).toMatchObject({ kind: "date", expression: { amount: -14, unit: "d" } });
    expect(workflowV2.parseTemplate("{{today + 1m}}")[0]).toMatchObject({ kind: "date", expression: { amount: 1, unit: "m" } });
  });

  it("marks a bad date expression as a date error, never as today", () => {
    expect(workflowV2.parseTemplate("{{today + 7}}")[0]).toMatchObject({ kind: "invalid", reason: "date" });
    expect(workflowV2.parseTemplate("{{today+x}}")[0]).toMatchObject({ kind: "invalid", reason: "date" });
    expect(workflowV2.parseTemplate("{{today + 7 years}}")[0]).toMatchObject({ kind: "invalid", reason: "date" });
  });

  it("marks empty and unclosed placeholders as syntax errors", () => {
    expect(workflowV2.parseTemplate("{{}}")[0]).toMatchObject({ kind: "invalid", reason: "syntax" });
    expect(workflowV2.parseTemplate("Hello {{task.title")).toEqual([
      { kind: "text", text: "Hello " },
      { kind: "invalid", raw: "{{task.title", reason: "syntax" },
    ]);
  });

  it("returns no segments for an empty template", () => {
    expect(workflowV2.parseTemplate("")).toEqual([]);
  });
});

describe("validateTemplate", () => {
  const paths = ["task.title", "assignee.name", "today"];

  it("passes when every path is offered and every date is valid", () => {
    expect(workflowV2.validateTemplate("{{task.title}} by {{assignee.name}}, due {{today + 7d}}", paths)).toEqual({
      ok: true,
    });
  });

  it("names an unknown path", () => {
    expect(workflowV2.validateTemplate("{{task.nope}} and {{task.title}}", paths)).toEqual({
      ok: false,
      unknown: ["{{task.nope}}"],
      badDates: [],
    });
  });

  it("names a bad date expression separately", () => {
    expect(workflowV2.validateTemplate("Due {{today + 7}}", paths)).toEqual({
      ok: false,
      unknown: [],
      badDates: ["{{today + 7}}"],
    });
  });

  it("names a malformed placeholder as unknown", () => {
    const result = workflowV2.validateTemplate("Hello {{task.title", paths);
    expect(result).toEqual({ ok: false, unknown: ["{{task.title"], badDates: [] });
  });

  it("reports each problem once", () => {
    const result = workflowV2.validateTemplate("{{x.y}} {{x.y}}", paths);
    expect(result).toEqual({ ok: false, unknown: ["{{x.y}}"], badDates: [] });
  });
});

describe("renderTemplate", () => {
  it("substitutes values and date expressions", () => {
    expect(
      workflowV2.renderTemplate(
        "{{task.title}} due {{today + 7d}}",
        { "task.title": "Ship it" },
        { now: NOW, timeZone: "UTC" },
      ),
    ).toBe("Ship it due 2026-12-24");
  });

  it("moves months and clamps to the month end", () => {
    expect(
      workflowV2.renderTemplate("{{today + 1m}}", {}, { now: new Date("2026-01-31T12:00:00Z"), timeZone: "UTC" }),
    ).toBe("2026-02-28");
  });

  it("subtracts weeks", () => {
    expect(workflowV2.renderTemplate("{{today - 2w}}", {}, { now: NOW, timeZone: "UTC" })).toBe("2026-12-03");
  });

  it("takes today in the given zone", () => {
    const lateUtc = new Date("2026-12-16T23:30:00Z");
    expect(workflowV2.renderTemplate("{{today}}", {}, { now: lateUtc, timeZone: "Asia/Riyadh" })).toBe("2026-12-17");
    expect(workflowV2.renderTemplate("{{today}}", {}, { now: lateUtc, timeZone: "UTC" })).toBe("2026-12-16");
  });

  it("renders a missing value as empty text", () => {
    expect(workflowV2.renderTemplate("Hi {{assignee.name}}!", {}, { now: NOW })).toBe("Hi !");
  });

  it("renders lists and dates as text", () => {
    // Dates render in the zone as "YYYY-MM-DD HH:mm". This test uses UTC, the default zone.
    expect(workflowV2.renderTemplate("{{task.tags}}", { "task.tags": ["a", "b"] }, { now: NOW })).toBe("a, b");
    expect(
      workflowV2.renderTemplate(
        "{{task.dueDate}}",
        { "task.dueDate": new Date("2026-12-20T00:00:00Z") },
        { now: NOW, timeZone: "UTC" },
      ),
    ).toBe("2026-12-20 00:00");
  });

  it("does not read inherited properties (the prototype holds a value under the same name)", () => {
    const values = Object.create({ secret: "leak", toString: () => "leak" }) as Record<string, unknown>;
    expect(Object.hasOwn(values, "secret")).toBe(false);
    expect(workflowV2.renderTemplate("{{secret}}|{{toString}}|{{__proto__}}", values, { now: NOW })).toBe("||");
    expect(workflowV2.renderTemplate("{{constructor}}|{{__proto__.x}}", {}, { now: NOW })).toBe("|");
    expect(workflowV2.renderTemplate("{{hasOwnProperty}}", { own: 1 }, { now: NOW })).toBe("");
  });

  it("escapes values for HTML and keeps the author's literal text", () => {
    const rendered = workflowV2.renderTemplate(
      "<p>{{task.title}}</p>",
      { "task.title": `<b>&"'` },
      { now: NOW, escapeHtml: true },
    );
    expect(rendered).toBe("<p>&lt;b&gt;&amp;&quot;&#39;</p>");
  });

  it("does not escape when escapeHtml is off", () => {
    expect(workflowV2.renderTemplate("{{task.title}}", { "task.title": "<b>" }, { now: NOW })).toBe("<b>");
  });

  it("throws on a bad date expression rather than using now", () => {
    expect(() => workflowV2.renderTemplate("{{today + 7}}", {}, { now: NOW })).toThrow(workflowV2.TemplateError);
  });

  it("throws on a malformed placeholder", () => {
    expect(() => workflowV2.renderTemplate("{{task.title", {}, { now: NOW })).toThrow(workflowV2.TemplateError);
  });
});
