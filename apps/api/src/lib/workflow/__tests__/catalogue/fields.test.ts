import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

describe("config field kinds", () => {
  it("are the kinds of research R1, each once", () => {
    const expected = [
      "project", "section", "status",
      "member", "members",
      "space", "spaceField", "form", "formField",
      "table", "tableField", "record",
      "inboundEndpoint", "outboundEndpoint",
      "workflow", "subCalendar", "processTemplate", "projectTemplate", "page", "pageTemplate",
      "tag", "customField",
      "text", "templateText", "longTemplateText",
      "dateExpression", "duration", "schedule", "number", "boolean", "choice", "keyValue",
    ];
    expect([...workflowV2.CONFIG_FIELD_KINDS]).toEqual(expected);
    expect(new Set(workflowV2.CONFIG_FIELD_KINDS).size).toBe(expected.length);
  });

  it("makes section and status depend on the project", () => {
    expect([...workflowV2.PROJECT_DEPENDENT_KINDS]).toEqual(["section", "status"]);
  });

  it("accepts a well-formed descriptor, with or without dependsOn", () => {
    expect(
      workflowV2.ConfigFieldSchema.safeParse({ key: "sectionId", label: "Section", kind: "section", required: true, dependsOn: "projectId" })
        .success,
    ).toBe(true);
    expect(
      workflowV2.ConfigFieldSchema.safeParse({ key: "title", label: "Title", kind: "templateText", required: true }).success,
    ).toBe(true);
  });

  it("refuses a kind that is not in the catalogue", () => {
    expect(
      workflowV2.ConfigFieldSchema.safeParse({ key: "x", label: "X", kind: "url", required: false }).success,
    ).toBe(false);
  });

  it("refuses a descriptor without a label", () => {
    expect(
      workflowV2.ConfigFieldSchema.safeParse({ key: "x", label: "", kind: "text", required: false }).success,
    ).toBe(false);
  });
});

describe("condition field kinds", () => {
  it("are the ten kinds of research R7", () => {
    expect([...workflowV2.CONDITION_FIELD_KINDS]).toEqual([
      "text", "number", "date", "datetime", "choice", "list", "person", "people", "boolean", "changed",
    ]);
  });

  it("accepts a typed path and refuses an unknown kind", () => {
    expect(
      workflowV2.ConditionFieldSchema.safeParse({ path: "task.dueDate", label: "Due date", kind: "date" }).success,
    ).toBe(true);
    expect(
      workflowV2.ConditionFieldSchema.safeParse({ path: "task.dueDate", label: "Due date", kind: "string" }).success,
    ).toBe(false);
  });
});
