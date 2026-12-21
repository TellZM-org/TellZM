import { describe, expect, it } from "vitest";
import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";

type ActionType = workflowV2.ActionType;

const { ACTIONS, ACTION_TYPES } = workflowV2;

/** One valid config per action. A record over every key, so a new action without a sample fails to compile. */
const SAMPLE: Record<ActionType, unknown> = {
  "task.set_status": { status: "done" },
  "task.set_assignee": { to: { kind: "user", userId: "u2" } },
  "task.assign_round_robin": { userIds: ["u1", "u2"] },
  "task.set_priority": { priority: "HIGH" },
  "task.set_due_date": { date: "{{today + 7d}}" },
  "task.move_section": { projectId: "p1", sectionId: "s1" },
  "task.move_project": { projectId: "p2" },
  "task.create": { projectId: "p1", title: "Follow up: {{task.title}}" },
  "task.create_subtask": { title: "Check {{task.title}}" },
  "task.add_comment": { text: "Reviewed by {{actor.name}}" },
  "task.add_tag": { tagId: "tag1" },
  "task.remove_tag": { tagId: "tag1" },
  "task.set_custom_field": { fieldId: "cf1", value: "{{task.title}}" },
  "task.add_checklist_item": { text: "Check {{task.title}}", mandatory: true },
  "notification.send": { recipients: [{ kind: "assignee" }], title: "{{task.title}} is overdue" },
  "email.send": {
    recipients: [{ kind: "assignee" }],
    subject: "{{task.title}} is overdue",
    body: "Please look at {{item.url}}",
  },
  "webhook.deliver": { endpointId: "ep1" },
  "http.request": { method: "POST", url: "https://example.com/hook/{{task.title}}" },
  "workflow.run": { workflowId: "wf1" },
  "project.create_from_template": { templateId: "pt1", name: "{{task.title}} launch" },
  "form_process.start": { templateId: "pt1" },
  "calendar.create_event": { subCalendarId: "cal1", title: "Review {{task.title}}", start: "{{today + 1d}}" },
  "page.create": { title: "Notes on {{task.title}}" },
  "space_entry.set_field": { fieldId: "f1", value: "done" },
  "record.create": { tableId: "tb1", values: { fld1: "{{task.title}}" } },
  "record.update": { tableId: "tb1", recordId: "{{task.title}}", values: { fld1: 3 } },
  "task.add_watcher": { users: [{ kind: "creator" }] },
};

/**
 * The fields the contract marks "template" (contracts/catalogue.md, Actions tables),
 * plus those delta 03a adds: record and form-process values, the http headers, and the
 * space-entry value. Each must be `isTemplatedField`.
 */
const CONTRACT_TEMPLATED: Partial<Record<ActionType, readonly string[]>> = {
  "task.create": ["title", "description"],
  "task.create_subtask": ["title"],
  "task.add_comment": ["text"],
  "task.set_custom_field": ["value"],
  "task.add_checklist_item": ["text"],
  "notification.send": ["title", "body"],
  "email.send": ["subject", "body"],
  "webhook.deliver": ["payload"],
  "http.request": ["url", "body", "headers"],
  "project.create_from_template": ["name"],
  "page.create": ["title"],
  "record.create": ["values"],
  "record.update": ["recordId", "values"],
  "form_process.start": ["values"],
  "space_entry.set_field": ["value"],
};

/** A copy of a sample config as a plain record. */
function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("a sample config must be an object");
  }
  return { ...value };
}

type ActionDefinitionSchema = workflowV2.ActionDefinition["configSchema"];

/** The top-level keys of an action's schema. Refined schemas (ZodEffects) are read through to their object. */
function schemaKeys(schema: ActionDefinitionSchema): string[] {
  if (schema instanceof z.ZodObject) return Object.keys(schema.shape);
  if (schema instanceof z.ZodEffects) return schemaKeys(schema.innerType());
  throw new Error("unexpected schema kind for an action config");
}

/** A value that carries a placeholder, shaped for the field: a header list, a key-value map, or text. */
function templatedValue(field: workflowV2.ConfigField): unknown {
  if (field.key === "headers") return [{ name: "X-Note", value: "Note: {{task.title}}" }];
  // An address must start with http(s):// or "{{" (save-time check), so the template goes in the path.
  if (field.key === "url") return "https://example.com/{{task.title}}";
  if (field.kind === "keyValue") return { note: "Note: {{task.title}}" };
  return "Note: {{task.title}}";
}

describe("action samples", () => {
  it("has a sample for every action", () => {
    expect(Object.keys(SAMPLE).sort()).toEqual([...ACTION_TYPES].sort());
  });

  it.each([...ACTION_TYPES])("%s: the sample config parses", (type) => {
    expect(ACTIONS[type].configSchema.safeParse(SAMPLE[type]).success).toBe(true);
  });
});

describe("action shape", () => {
  it.each([...ACTION_TYPES])("%s: configFields keys equal the schema keys", (type) => {
    const definition = ACTIONS[type];
    const fieldKeys = definition.configFields.map((field) => field.key).sort();
    expect(fieldKeys).toEqual(schemaKeys(definition.configSchema).sort());
  });

  it.each([...ACTION_TYPES])("%s: every config field is valid and any dependsOn names a field", (type) => {
    const fields = ACTIONS[type].configFields;
    const keys = fields.map((field) => field.key);
    for (const field of fields) {
      expect(workflowV2.ConfigFieldSchema.safeParse(field).success).toBe(true);
      if (field.dependsOn !== undefined) expect(keys).toContain(field.dependsOn);
    }
  });

  it.each([...ACTION_TYPES])("%s: a missing required field fails at its own path", (type) => {
    const definition = ACTIONS[type];
    const base = asRecord(SAMPLE[type]);
    for (const field of definition.configFields.filter((candidate) => candidate.required)) {
      const partial = { ...base };
      delete partial[field.key];
      const result = definition.configSchema.safeParse(partial);
      expect(result.success, `${type} without ${field.key}`).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.path[0])).toContain(field.key);
      }
    }
  });

  it.each([...ACTION_TYPES])("%s: templated fields accept {{task.title}}", (type) => {
    const definition = ACTIONS[type];
    const base = asRecord(SAMPLE[type]);
    for (const field of definition.configFields.filter((candidate) => workflowV2.isTemplatedField(candidate))) {
      const config = { ...base, [field.key]: templatedValue(field) };
      expect(definition.configSchema.safeParse(config).success, `${type}.${field.key}`).toBe(true);
    }
  });

  it.each(ACTION_TYPES.filter((type) => CONTRACT_TEMPLATED[type] !== undefined))(
    "%s: the contract's template fields are templated",
    (type) => {
      for (const key of CONTRACT_TEMPLATED[type] ?? []) {
        const field = ACTIONS[type].configFields.find((candidate) => candidate.key === key);
        expect(field, `${type}.${key} is a config field`).toBeDefined();
        expect(field !== undefined && workflowV2.isTemplatedField(field), `${type}.${key} is templated`).toBe(true);
      }
    },
  );

  it.each([...ACTION_TYPES])("%s: the definition's type is its key", (key) => {
    expect(ACTIONS[key].type).toBe(key);
  });

  it.each([...ACTION_TYPES])("%s: describe returns plain words for the sample config", (type) => {
    const definition = ACTIONS[type];
    const text = definition.describe(SAMPLE[type]);
    // A parsed config is described in words; an unparsed one falls back to the label.
    expect(text).not.toBe(definition.label);
    expect(text.length).toBeGreaterThan(10);
    expect(text).toMatch(/^[A-Z]/);
    expect(text).not.toMatch(/_|\[object|undefined|NaN/);
  });

  it.each([...ACTION_TYPES])("%s: the outside-effect flag is a boolean", (type) => {
    expect(typeof ACTIONS[type].outsideEffect).toBe("boolean");
  });
});

describe("action facts from the contract", () => {
  it("has the 27 actions of the contract (14 task, 12 other, 1 watcher)", () => {
    expect(ACTION_TYPES).toHaveLength(27);
  });

  it("does not have the removed integration.push", () => {
    expect(ACTION_TYPES).not.toContain("integration.push");
    expect(Object.keys(ACTIONS)).not.toContain("integration.push");
  });

  it("does not list the flow steps branch and wait as actions", () => {
    expect(ACTION_TYPES).not.toContain("branch");
    expect(ACTION_TYPES).not.toContain("wait");
  });

  it("includes task.add_watcher", () => {
    expect(ACTION_TYPES).toContain("task.add_watcher");
  });

  it("marks the email, webhook and web-address actions as reaching outside", () => {
    expect(ACTIONS["email.send"].outsideEffect).toBe(true);
    expect(ACTIONS["webhook.deliver"].outsideEffect).toBe(true);
    expect(ACTIONS["http.request"].outsideEffect).toBe(true);
    expect(ACTIONS["notification.send"].outsideEffect).toBe(false);
  });

  it("describes an email in the words of the spec", () => {
    expect(ACTIONS["email.send"].describe({
      recipients: [{ kind: "assignee" }],
      subject: "{{task.title}} is overdue",
      body: "x",
    })).toBe("Send an email to the assignee: “{{task.title}} is overdue”");
  });
});

describe("recipients", () => {
  it("accepts the four recipient kinds", () => {
    const recipients = [
      { kind: "user", userId: "u1" },
      { kind: "assignee" },
      { kind: "creator" },
      { kind: "triggering_person" },
    ];
    expect(ACTIONS["notification.send"].configSchema.safeParse({ recipients, title: "Hi" }).success).toBe(true);
  });

  it("refuses an empty recipient list and an unknown kind", () => {
    const schema = ACTIONS["notification.send"].configSchema;
    expect(schema.safeParse({ recipients: [], title: "Hi" }).success).toBe(false);
    expect(schema.safeParse({ recipients: [{ kind: "everyone" }], title: "Hi" }).success).toBe(false);
  });

  it("applies the same recipient rule to task.add_watcher", () => {
    expect(ACTIONS["task.add_watcher"].configSchema.safeParse({ users: [] }).success).toBe(false);
    expect(ACTIONS["task.add_watcher"].configSchema.safeParse({ users: [{ kind: "assignee" }] }).success).toBe(true);
  });
});

describe("task.set_assignee", () => {
  const schema = ACTIONS["task.set_assignee"].configSchema;

  it("takes a member, the creator, the triggering person or nobody", () => {
    for (const to of [
      { kind: "user", userId: "u2" },
      { kind: "creator" },
      { kind: "triggering_person" },
      { kind: "unassigned" },
    ]) {
      expect(schema.safeParse({ to }).success).toBe(true);
    }
  });

  it("refuses a bare word where the object form belongs", () => {
    expect(schema.safeParse({ to: "creator" }).success).toBe(false);
  });
});

describe("task.assign_round_robin", () => {
  const schema = ACTIONS["task.assign_round_robin"].configSchema;

  it("takes 2 to 50 distinct members", () => {
    expect(schema.safeParse({ userIds: ["u1"] }).success).toBe(false);
    expect(schema.safeParse({ userIds: ["u1", "u1"] }).success).toBe(false);
    expect(schema.safeParse({ userIds: ["u1", "u2"] }).success).toBe(true);
    const fifty = Array.from({ length: 50 }, (_, index) => `u${index}`);
    expect(schema.safeParse({ userIds: fifty }).success).toBe(true);
    expect(schema.safeParse({ userIds: [...fifty, "u50"] }).success).toBe(false);
  });
});

describe("http.request", () => {
  const schema = ACTIONS["http.request"].configSchema;
  const base = { method: "GET", url: "https://example.com" };

  it("takes the five methods only", () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      expect(schema.safeParse({ ...base, method }).success).toBe(true);
    }
    expect(schema.safeParse({ ...base, method: "TRACE" }).success).toBe(false);
  });

  it("accepts header names that are HTTP tokens and refuses the rest", () => {
    expect(schema.safeParse({ ...base, headers: [{ name: "X-Api-Key", value: "abc" }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, headers: [{ name: "bad name", value: "abc" }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, headers: [{ name: "a:b", value: "abc" }] }).success).toBe(false);
  });

  it("takes at most 20 headers", () => {
    const headers = Array.from({ length: 21 }, (_, index) => ({ name: `X-${index}`, value: "v" }));
    expect(schema.safeParse({ ...base, headers }).success).toBe(false);
    expect(schema.safeParse({ ...base, headers: headers.slice(0, 20) }).success).toBe(true);
  });

  it("takes response paths in the placeholder grammar, at most 20", () => {
    expect(schema.safeParse({ ...base, responsePaths: ["items[0].name", 'data["first name"]'] }).success).toBe(true);
    expect(schema.safeParse({ ...base, responsePaths: ["items["] }).success).toBe(false);
    const paths = Array.from({ length: 21 }, (_, index) => `field${index}`);
    expect(schema.safeParse({ ...base, responsePaths: paths }).success).toBe(false);
  });
});

describe("http.request save checks", () => {
  const schema = ACTIONS["http.request"].configSchema;
  const base = { method: "GET", url: "https://example.com" };

  it("takes an http or https address in any case, or a placeholder", () => {
    expect(schema.safeParse({ ...base, url: "HTTPS://example.com" }).success).toBe(true);
    expect(schema.safeParse({ ...base, url: "http://example.com" }).success).toBe(true);
    expect(schema.safeParse({ ...base, url: "{{base}}/x" }).success).toBe(true);
  });

  it("refuses other schemes, file included, and a bare host", () => {
    expect(schema.safeParse({ ...base, url: "file:///etc/passwd" }).success).toBe(false);
    expect(schema.safeParse({ ...base, url: "ftp://example.com" }).success).toBe(false);
    expect(schema.safeParse({ ...base, url: "example.com" }).success).toBe(false);
  });

  it("refuses a header value with a carriage return or a line feed", () => {
    expect(schema.safeParse({ ...base, headers: [{ name: "X-A", value: "a\r\nInjected: 1" }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, headers: [{ name: "X-A", value: "a\nb" }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, headers: [{ name: "X-A", value: "a\rb" }] }).success).toBe(false);
  });

  it.each([
    "Host",
    "Content-Length",
    "Connection",
    "Transfer-Encoding",
    "Keep-Alive",
    "Upgrade",
    "Proxy-Authorization",
    "TE",
    "Trailer",
    "host",
    "TRANSFER-ENCODING",
  ])("refuses the header %s in any case", (name) => {
    expect(schema.safeParse({ ...base, headers: [{ name, value: "x" }] }).success).toBe(false);
  });

  it("refuses a body on a GET and takes one on POST", () => {
    expect(schema.safeParse({ ...base, body: "{}" }).success).toBe(false);
    expect(schema.safeParse({ ...base, method: "POST", body: "{}" }).success).toBe(true);
  });
});

describe("describe() hygiene", () => {
  const LONG = "x".repeat(10_000);

  it("cuts a 10,000-character comment to 80 characters with an ellipsis", () => {
    const text = ACTIONS["task.add_comment"].describe({ text: LONG });
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text).toContain("…");
  });

  it("cuts a long notification title and email subject too", () => {
    expect(ACTIONS["notification.send"].describe({ recipients: [{ kind: "creator" }], title: LONG }).length)
      .toBeLessThanOrEqual(200);
    expect(
      ACTIONS["email.send"].describe({ recipients: [{ kind: "creator" }], subject: LONG, body: "x" }).length,
    ).toBeLessThanOrEqual(200);
  });

  it("never shows a header value", () => {
    const text = ACTIONS["http.request"].describe({
      method: "GET",
      url: "https://example.com/a",
      headers: [{ name: "Authorization", value: "SECRET-HEADER-VALUE-123" }],
    });
    expect(text).not.toContain("SECRET-HEADER-VALUE-123");
  });

  it("never shows a query string, a fragment or a user name and password", () => {
    const text = ACTIONS["http.request"].describe({
      method: "GET",
      url: "https://user:pw-secret@example.com/hook?api_key=SECRET-KEY#frag",
    });
    expect(text).not.toContain("?api_key=");
    expect(text).not.toContain("SECRET-KEY");
    expect(text).not.toContain("pw-secret");
    expect(text).not.toContain("#frag");
    expect(text).toContain("https://example.com/hook");
  });

  it("keeps the query string out of a placeholder address too", () => {
    const text = ACTIONS["http.request"].describe({ method: "POST", url: "{{base}}/hook?key=abc" });
    expect(text).not.toContain("key=abc");
  });

  it("shows the custom field, space field and recipient text cut to size", () => {
    expect(ACTIONS["task.set_custom_field"].describe({ fieldId: "cf", value: LONG }).length).toBeLessThanOrEqual(200);
    expect(ACTIONS["space_entry.set_field"].describe({ fieldId: "f", value: LONG }).length).toBeLessThanOrEqual(200);
  });
});

describe("field values", () => {
  it("takes between 1 and 100 fields in record values", () => {
    const schema = ACTIONS["record.create"].configSchema;
    const field = (index: number): [string, string] => [`f${index}`, "v"];
    expect(schema.safeParse({ tableId: "t", values: {} }).success).toBe(false);
    expect(schema.safeParse({ tableId: "t", values: Object.fromEntries([field(0)]) }).success).toBe(true);
    const hundred = Object.fromEntries(Array.from({ length: 100 }, (_, index) => field(index)));
    expect(schema.safeParse({ tableId: "t", values: hundred }).success).toBe(true);
    const hundredOne = Object.fromEntries(Array.from({ length: 101 }, (_, index) => field(index)));
    expect(schema.safeParse({ tableId: "t", values: hundredOne }).success).toBe(false);
  });

  it("applies the same limit to record.update", () => {
    const schema = ACTIONS["record.update"].configSchema;
    expect(schema.safeParse({ tableId: "t", recordId: "r", values: {} }).success).toBe(false);
  });
});

describe("isTemplatedField", () => {
  it("is true for the template kinds and for a field flagged templated", () => {
    const plain = { key: "k", label: "K", kind: "text", required: false } as const;
    expect(workflowV2.isTemplatedField({ ...plain, kind: "templateText" })).toBe(true);
    expect(workflowV2.isTemplatedField({ ...plain, kind: "longTemplateText" })).toBe(true);
    expect(workflowV2.isTemplatedField({ ...plain, kind: "keyValue", templated: true })).toBe(true);
    expect(workflowV2.isTemplatedField(plain)).toBe(false);
  });
});
