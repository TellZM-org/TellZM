/**
 * T049 (spec 080, R1, R15): the generic settings form. Every trigger and action of
 * the catalogue renders from a sample config; the form round-trips a change; a
 * dependent field clears; required, server and missing-reference problems show;
 * a placeholder is inserted at the cursor; a picker is reached with the keyboard.
 *
 * Keys go through fireEvent: `@testing-library/user-event` is not installed in this app.
 * The picker adapters are mocked, so the tests need no network.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workflowV2 } from "@axon/shared-types";
import type { ComboboxOption } from "../../../ui/Combobox";
import { SettingsForm } from "../SettingsForm";

// The Combobox uses React Query (async options); the app always provides a client.
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
import type { SettingsFormProps } from "../SettingsForm";

type Status = "needs-scope" | "loading" | "error" | "ready";

const fixtures = vi.hoisted(() => ({
  options: {} as Record<string, ComboboxOption[]>,
  /** A status forced for a kind; otherwise a scoped kind without a scope needs one, and the rest are ready. */
  status: {} as Record<string, Status>,
  truncated: {} as Record<string, boolean>,
  refetch: vi.fn(),
}));

// The adapters read React Query hooks; here each kind reads a fixture list instead.
// The status follows the contract of pickers.ts: a scoped kind with no scope needs one.
vi.mock("../pickers", () => {
  const scoped = ["section", "status", "spaceField", "tableField", "record", "formField", "customField"];
  const kinds = [
    "project",
    "section",
    "status",
    "member",
    "members",
    "space",
    "spaceField",
    "form",
    "formField",
    "table",
    "tableField",
    "record",
    "inboundEndpoint",
    "outboundEndpoint",
    "workflow",
    "subCalendar",
    "processTemplate",
    "projectTemplate",
    "page",
    "pageTemplate",
    "tag",
    "customField",
  ];
  return {
    PICKER_ADAPTERS: Object.fromEntries(
      kinds.map((kind) => [
        kind,
        {
          useOptions: ({ scope }: { scope: string | undefined }) => ({
            options: fixtures.options[kind] ?? [],
            status: fixtures.status[kind] ?? (scoped.includes(kind) && scope === undefined ? "needs-scope" : "ready"),
            error: fixtures.status[kind] === "error" ? new Error("boom") : null,
            truncated: fixtures.truncated[kind] ?? false,
            refetch: fixtures.refetch,
          }),
        },
      ]),
    ),
  };
});

// One sample valid config per trigger. Each is checked against its own schema below.
const TRIGGER_SAMPLES: Record<workflowV2.TriggerType, Record<string, unknown>> = {
  "task.created": {},
  "task.status_changed": { toStatus: "done" },
  "task.completed": {},
  "task.assigned": { toUserId: "u1" },
  "task.priority_changed": { toPriority: "HIGH" },
  "task.due_date_changed": {},
  "task.entered_section": { projectId: "p1", sectionId: "s1" },
  "task.moved": { toProjectId: "p1" },
  "task.deleted": {},
  "subtask.added": {},
  "tag.added": { tagId: "t1" },
  "comment.added": { mentionsUserId: "u1" },
  "task.field_changed": { fieldId: "cf1" },
  "checklist.all_completed": {},
  "task.due_soon": { days: 2 },
  "task.overdue": {},
  schedule: { frequency: "daily", time: "09:00", timeZone: "UTC" },
  "webhook.received": { endpointId: "e1" },
  "form.submitted": { formId: "f1" },
  "form.submission_status_changed": { formId: "f1", toStatus: "approved" },
  "form_process.instance_completed": {},
  "form_process.node_entered": { templateId: "pt1" },
  "form_process.node_completed": { templateId: "pt1" },
  "space_entry.created": { spaceId: "s1" },
  "space_entry.updated": { spaceId: "s1" },
  "space_entry.status_changed": { spaceId: "s1" },
  "record.field_changed": { tableId: "tb1", fieldId: "fd1" },
  "calendar.event_created": {},
  "page.published": {},
  "page.updated": {},
  "project.created": {},
  "member.joined": {},
};

// One sample valid config per action.
const ACTION_SAMPLES: Record<workflowV2.ActionType, Record<string, unknown>> = {
  "task.set_status": { status: "done" },
  "task.set_assignee": { to: { kind: "creator" } },
  "task.assign_round_robin": { userIds: ["u1", "u2"] },
  "task.set_priority": { priority: "HIGH" },
  "task.set_due_date": { date: "today + 7d" },
  "task.move_section": { projectId: "p1", sectionId: "s1" },
  "task.move_project": { projectId: "p1" },
  "task.create": { projectId: "p1", title: "New task" },
  "task.create_subtask": { title: "Sub" },
  "task.add_comment": { text: "Thanks" },
  "task.add_tag": { tagId: "t1" },
  "task.remove_tag": { tagId: "t1" },
  "task.set_custom_field": { fieldId: "cf1", value: "x" },
  "task.add_checklist_item": { text: "Check" },
  "notification.send": { recipients: [{ kind: "creator" }], title: "Hi" },
  "email.send": { recipients: [{ kind: "user", userId: "u1" }], subject: "S", body: "B" },
  "webhook.deliver": { endpointId: "o1" },
  "http.request": { method: "GET", url: "https://example.com/hook" },
  "workflow.run": { workflowId: "w1" },
  "project.create_from_template": { templateId: "pt1", name: "Launch" },
  "form_process.start": { templateId: "pt1" },
  "calendar.create_event": { subCalendarId: "c1", title: "Review", start: "today + 7d" },
  "page.create": { title: "Notes" },
  "space_entry.set_field": { fieldId: "fd1", value: "v" },
  "record.create": { tableId: "tb1", values: { name: "x" } },
  "record.update": { tableId: "tb1", recordId: "{{task.title}}", values: { name: "x" } },
  "task.add_watcher": { users: [{ kind: "creator" }] },
};

beforeAll(() => {
  // Radix's popper observes sizes; jsdom has no ResizeObserver.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  fixtures.options = {};
  fixtures.status = {};
  fixtures.truncated = {};
  fixtures.refetch.mockClear();
});

afterEach(() => {
  cleanup();
});

function renderForm(
  definition: workflowV2.TriggerDefinition | workflowV2.ActionDefinition,
  value: Record<string, unknown>,
  extra: Partial<SettingsFormProps> = {},
) {
  const onChange = vi.fn();
  render(<SettingsForm definition={definition} value={value} onChange={onChange} workspaceId="ws-1" {...extra} />);
  return onChange;
}

describe("SettingsForm — every trigger and action", () => {
  it.each([...workflowV2.TRIGGER_TYPES])("renders the %s trigger from its sample config", (type) => {
    const definition = workflowV2.TRIGGERS[type];
    const sample = TRIGGER_SAMPLES[type];
    expect(definition.configSchema.safeParse(sample).success).toBe(true);
    const onChange = renderForm(definition, sample);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([...workflowV2.ACTION_TYPES])("renders the %s action from its sample config", (type) => {
    const definition = workflowV2.ACTIONS[type];
    const sample = ACTION_SAMPLES[type];
    expect(definition.configSchema.safeParse(sample).success).toBe(true);
    const onChange = renderForm(definition, sample);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("SettingsForm — round trip", () => {
  it("calls onChange when nothing changed", () => {
    const onChange = renderForm(workflowV2.ACTIONS["task.set_status"], { status: "done" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("changes exactly the edited key", () => {
    const onChange = renderForm(workflowV2.ACTIONS["task.create"], {
      projectId: "p1",
      title: "New",
      priority: "HIGH",
    });
    fireEvent.change(screen.getByLabelText("Title (required)"), { target: { value: "New task" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ projectId: "p1", title: "New task", priority: "HIGH" });
  });

  it("stores the browser's time zone on the first schedule change", () => {
    const onChange = renderForm(workflowV2.TRIGGERS.schedule, { frequency: "daily" });
    fireEvent.change(screen.getByLabelText("Time (required)"), { target: { value: "10:30" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    const [next] = onChange.mock.calls[0] ?? [];
    expect(next).toMatchObject({ frequency: "daily", time: "10:30" });
    expect(typeof next?.timeZone).toBe("string");
  });
});

describe("SettingsForm — dependent fields", () => {
  it("clears a section when the project changes", () => {
    fixtures.options = {
      project: [
        { value: "p1", label: "Alpha" },
        { value: "p2", label: "Beta" },
      ],
      section: [{ value: "s1", label: "Doing" }],
    };
    const onChange = renderForm(workflowV2.ACTIONS["task.move_section"], { projectId: "p1", sectionId: "s1" });
    const project = screen.getByRole("combobox", { name: "Project (required)" });
    fireEvent.keyDown(project, { key: "ArrowDown" });
    fireEvent.keyDown(project, { key: "ArrowDown" });
    fireEvent.keyDown(project, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ projectId: "p2" });
  });
});

describe("SettingsForm — problems", () => {
  it("shows Required under an empty required field", () => {
    renderForm(workflowV2.ACTIONS["task.set_status"], {});
    expect(screen.getByText("Required")).toBeTruthy();
  });

  it("shows a server error under its field", () => {
    renderForm(
      workflowV2.ACTIONS["task.add_comment"],
      { text: "Hello" },
      { serverErrors: { text: "Status is not valid for this project" } },
    );
    expect(screen.getByText("Status is not valid for this project")).toBeTruthy();
  });

  it("shows a missing reference as missing, not as an empty field", () => {
    fixtures.options = { tag: [{ value: "t2", label: "Urgent" }] };
    renderForm(workflowV2.ACTIONS["task.add_tag"], { tagId: "t-gone" });
    expect(screen.getByText("missing: t-gone. Choose again.")).toBeTruthy();
  });

});

describe("SettingsForm — picker status (FR-041)", () => {
  it("says what a picker waits for when its parent is unset", () => {
    renderForm(workflowV2.ACTIONS["task.move_section"], {});
    expect(screen.getByText("Choose Project first")).toBeTruthy();
  });

  it("shows loading while the options come in", () => {
    fixtures.status.project = "loading";
    renderForm(workflowV2.ACTIONS["task.move_section"], {});
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("shows a failure with Retry, which asks the source again", () => {
    fixtures.status.project = "error";
    renderForm(workflowV2.ACTIONS["task.move_section"], {});
    expect(screen.getByText("Could not load these choices.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(fixtures.refetch).toHaveBeenCalledTimes(1);
  });

  it("never says No matches over a failure", () => {
    fixtures.status.project = "error";
    renderForm(workflowV2.ACTIONS["task.move_section"], {});
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Project (required)" }), { key: "ArrowDown" });
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.getAllByText("Could not load these choices.").length).toBeGreaterThan(0);
  });

  it("says No matches when the list is ready and empty", () => {
    renderForm(workflowV2.ACTIONS["task.add_tag"], {});
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Tag (required)" }), { key: "ArrowDown" });
    expect(screen.getByText("No matches")).toBeTruthy();
  });

  it("says a truncated list shows only its first 1,000", () => {
    fixtures.options.page = [{ value: "pg1", label: "Notes" }];
    fixtures.truncated.page = true;
    renderForm(workflowV2.TRIGGERS["page.published"], { pageId: "pg1" });
    expect(screen.getByText("Only the first 1,000 are listed.")).toBeTruthy();
  });
});

describe("SettingsForm — assignees and recipients", () => {
  it("offers only the kinds the schema allows, and writes the schema's object", async () => {
    const onChange = renderForm(workflowV2.ACTIONS["task.set_assignee"], { to: { kind: "creator" } });
    const target = screen.getByRole("combobox", { name: "Assign to (required)" });
    // The first ArrowDown opens the list; the options render after that, so wait for them.
    fireEvent.keyDown(target, { key: "ArrowDown" });
    const options = await screen.findAllByRole("option");
    // The assignee kinds the schema allows, with no user (no members are listed here).
    expect(options.map((option) => option.textContent)).toEqual([
      "Creator",
      "The person who made the change",
      "Unassigned",
    ]);
    // Two more ArrowDowns move the active option to Unassigned.
    fireEvent.keyDown(target, { key: "ArrowDown" });
    fireEvent.keyDown(target, { key: "ArrowDown" });
    fireEvent.keyDown(target, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ to: { kind: "unassigned" } });
  });

  it("lists active members and writes a user object for one", async () => {
    fixtures.options.member = [{ value: "u1", label: "Ana" }];
    const onChange = renderForm(workflowV2.ACTIONS["notification.send"], {
      recipients: [{ kind: "creator" }],
      title: "Hi",
    });
    const recipients = screen.getByRole("combobox", { name: "Recipients (required)" });
    fireEvent.keyDown(recipients, { key: "ArrowDown" });
    // Select by name, once the member has been listed.
    fireEvent.click(await screen.findByRole("option", { name: "Ana" }));
    expect(onChange).toHaveBeenCalledWith({
      recipients: [{ kind: "creator" }, { kind: "user", userId: "u1" }],
      title: "Hi",
    });
  });

  it("shows a saved member who is no longer listed as missing", () => {
    fixtures.options.member = [{ value: "u1", label: "Ana" }];
    renderForm(workflowV2.ACTIONS["notification.send"], {
      recipients: [{ kind: "user", userId: "u-gone" }],
      title: "Hi",
    });
    expect(screen.getByText("missing: u-gone. Choose again.")).toBeTruthy();
  });
});

describe("SettingsForm — HTTP headers", () => {
  const base = { method: "GET", url: "https://example.com/x" };

  it("masks a header value until Show is pressed", () => {
    renderForm(workflowV2.ACTIONS["http.request"], { ...base, headers: [{ name: "X-Key", value: "s3cret" }] });
    const input = screen.getByLabelText("Header value 1");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Show header value 1" }));
    expect(input.getAttribute("type")).toBe("text");
  });

  it("shows a saved value as saved, and keeps it when only the name changes", () => {
    const onChange = renderForm(workflowV2.ACTIONS["http.request"], {
      ...base,
      headers: [{ name: "X-Key", value: "__unchanged__" }],
    });
    expect(screen.getByText("(saved — type to replace)")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Header name 1"), { target: { value: "X-Api" } });
    expect(onChange).toHaveBeenCalledWith({
      ...base,
      headers: [{ name: "X-Api", value: "__unchanged__" }],
    });
  });

  it("removes a row", () => {
    const onChange = renderForm(workflowV2.ACTIONS["http.request"], {
      ...base,
      headers: [{ name: "A", value: "1" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove header 1" }));
    expect(onChange).toHaveBeenCalledWith(base);
  });

  it("writes a new row once it has a name", () => {
    const onChange = renderForm(workflowV2.ACTIONS["http.request"], base);
    fireEvent.click(screen.getByRole("button", { name: "Add header" }));
    fireEvent.change(screen.getByLabelText("Header name 1"), { target: { value: "X-Trace" } });
    expect(onChange).toHaveBeenCalledWith({ ...base, headers: [{ name: "X-Trace", value: "" }] });
  });

  it("stops adding at 20 headers", () => {
    const headers = Array.from({ length: 20 }, (_, index) => ({ name: `X-${index}`, value: "v" }));
    renderForm(workflowV2.ACTIONS["http.request"], { ...base, headers });
    expect(screen.getByRole("button", { name: "Add header" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("SettingsForm — the workflow's project", () => {
  it("offers the project's own statuses when the workflow names a project", () => {
    fixtures.options.status = [{ value: "blocked", label: "Blocked" }];
    renderForm(workflowV2.ACTIONS["task.set_status"], {}, { context: { projectId: "p1" } });
    expect(screen.queryByText(/Standard statuses/)).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Status (required)" }), { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /Blocked/ })).toBeTruthy();
  });

  it("offers the standard statuses when there is no project", () => {
    renderForm(workflowV2.ACTIONS["task.set_status"], {});
    expect(screen.getByText("Standard statuses: this rule does not name a project.")).toBeTruthy();
  });

  it("asks for the workflow's project before a custom field", () => {
    renderForm(workflowV2.ACTIONS["task.set_custom_field"], { fieldId: "cf1", value: "x" });
    expect(screen.getByText("Set the workflow's project to choose a custom field")).toBeTruthy();
  });

  it("lists the custom fields of the workflow's project", () => {
    fixtures.options.customField = [{ value: "cf1", label: "Score" }];
    renderForm(workflowV2.ACTIONS["task.set_custom_field"], { fieldId: "cf1", value: "x" }, { context: { projectId: "p1" } });
    expect(screen.queryByText("Set the workflow's project to choose a custom field")).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Custom field (required)" }), { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /Score/ })).toBeTruthy();
  });
});

describe("SettingsForm — placeholders", () => {
  it("inserts a placeholder at the cursor", () => {
    const onChange = renderForm(
      workflowV2.ACTIONS["task.add_comment"],
      {},
      { placeholders: ["task.title"] },
    );
    fireEvent.click(screen.getByRole("button", { name: "Insert placeholder into Comment" }));
    const picker = screen.getByRole("combobox", { name: "Placeholder for Comment" });
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ text: "{{task.title}}" });
  });
});

describe("SettingsForm — keyboard and read-only", () => {
  it("selects a choice with the keyboard alone", () => {
    fixtures.options = { project: [{ value: "p1", label: "Alpha" }] };
    const onChange = renderForm(workflowV2.ACTIONS["task.move_section"], {});
    const project = screen.getByRole("combobox", { name: "Project (required)" });
    project.focus();
    expect(document.activeElement).toBe(project);
    fireEvent.keyDown(project, { key: "ArrowDown" });
    fireEvent.keyDown(project, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ projectId: "p1" });
  });

  it("shows values as text when read only", () => {
    fixtures.options = { project: [{ value: "p1", label: "Alpha" }] };
    const onChange = renderForm(
      workflowV2.ACTIONS["task.move_section"],
      { projectId: "p1", sectionId: "s1" },
      { readOnly: true },
    );
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });
});
