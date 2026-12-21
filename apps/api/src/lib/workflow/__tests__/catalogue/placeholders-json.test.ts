import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// Point 4 of delta 06c: with escape "json", every rendered template must parse as JSON.
// A placeholder inside a JSON string literal of the template is escaped as string content;
// one outside it inserts a whole JSON value.

const NOW = new Date("2026-12-17T10:00:00Z");

function render(template: string, x: unknown): string {
  return workflowV2.renderTemplate(template, { x }, { now: NOW, timeZone: "UTC", escape: "json" });
}

describe("JSON escaping in templates (point 4)", () => {
  it.each([
    ["null", null, null],
    ["a number", 3, 3],
    ["a string", "hi", "hi"],
    ["an array", [1, 2], [1, 2]],
    ["an object", { k: 1 }, { k: 1 }],
  ])("outside a string, %s is inserted as a JSON value", (_label, value, expected) => {
    const rendered = render('{"a": {{x}}}', value);

    expect(JSON.parse(rendered)).toEqual({ a: expected });
  });

  it("inside a string, a value with a quote and a backslash stays one string", () => {
    const value = 'say "hi" \\ there';

    const rendered = render('{"a": "{{x}}"}', value);

    expect(JSON.parse(rendered)).toEqual({ a: value });
  });

  it("inside a string, a value that tries to close the string stays one string", () => {
    const value = '","admin":true,"x":"';

    const rendered = render('{"a": "{{x}}", "b": 1}', value);

    expect(JSON.parse(rendered)).toEqual({ a: value, b: 1 });
  });

  it("the string state is read from the template only, not from the values", () => {
    // The first value holds an unescaped quote; the second placeholder is still outside a string.
    const rendered = workflowV2.renderTemplate(
      '{"a": "{{x}}", "b": {{y}}}',
      { x: 'q"', y: [true] },
      { now: NOW, timeZone: "UTC", escape: "json" },
    );

    expect(JSON.parse(rendered)).toEqual({ a: 'q"', b: [true] });
  });
});
