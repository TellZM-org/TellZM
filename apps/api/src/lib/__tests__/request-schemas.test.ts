/** What the request schemas do with a field that was not sent. The types say nothing about it. */
import {
  CreatePageCommentSchema,
  CreateProcessTemplateSchema,
  CreateRoleSchema,
  SetCustomFieldValueSchema,
  UpdateProcessTemplateSchema,
  UpdateProjectSchema,
  UpdateRecurringRuleSchema,
  UpdateRoleSchema,
  UpdateWidgetSchema,
  UpdateWorkspaceSchema,
  updateOf,
} from "@axon/shared-types";
import { describe, expect, it } from "vitest";
import { z } from "zod";

describe("an update changes only what was sent", () => {
  it.each([
    ["project", UpdateProjectSchema],
    ["process template", UpdateProcessTemplateSchema],
    ["recurring rule", UpdateRecurringRuleSchema],
    ["report widget", UpdateWidgetSchema],
    ["workspace", UpdateWorkspaceSchema],
  ])("%s", (_name, schema) => {
    expect(schema.parse({})).toEqual({});
  });

  it("a create still has its defaults, and an update still checks what it gets", () => {
    expect(CreateProcessTemplateSchema.shape.cadence.parse(undefined)).toBe("AD_HOC");
    const update = updateOf(z.object({ size: z.number().min(1).default(5) }));
    expect(update.parse({ size: 2 })).toEqual({ size: 2 });
    expect(update.safeParse({ size: 0 }).success).toBe(false);
  });
});

describe("a role", () => {
  it("names only the capabilities it sets", () => {
    expect(CreateRoleSchema.parse({ name: "Reader", capabilities: {} })).toEqual({ name: "Reader", capabilities: {} });
    expect(UpdateRoleSchema.parse({ capabilities: {} })).toEqual({ capabilities: {} });
  });

  it("cannot name a capability that does not exist", () => {
    expect(UpdateRoleSchema.safeParse({ capabilities: { nothing: true } }).success).toBe(false);
  });
});

it.each([
  ["custom field value", SetCustomFieldValueSchema],
  ["page comment", CreatePageCommentSchema],
])("a %s without its free-form part is not refused here", (_name, schema) => {
  expect(schema.safeParse({}).success).toBe(true);
});
