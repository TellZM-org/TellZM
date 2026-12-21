import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workflowV2 } from "@axon/shared-types";
import type { EditableRuleView, ReadOnlyRuleView, RuleView, WorkflowApprovalState } from "../../../../hooks/useWorkflow";
import { api } from "../../../../lib/api-client";
import type { Step } from "../../canvas/model";
import { RuleSummaryList } from "../RuleSummaryList";
import { pausedText, ruleSentence, stepSentence, waitSentence } from "../sentences";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, patch: vi.fn() } };
});

const TRIGGER = workflowV2.TRIGGERS["task.created"].describe({});

const STEP: Step = { id: "s1", kind: "action", type: "task.set_status", config: { status: "done" }, stopOnError: true };

function editable(overrides: Partial<EditableRuleView> = {}): EditableRuleView {
  return {
    id: "r1",
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps: [STEP],
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
    needsConversion: false,
    pausedReason: null,
    consecutiveFailures: 0,
    nextRunAt: null,
    summary: TRIGGER,
    ...overrides,
  };
}

function renderList(rules: RuleView[], canEdit = true, approvalState: WorkflowApprovalState = "not_needed") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RuleSummaryList
        workflowId="wf-1"
        workspaceId="ws-1"
        rules={rules}
        canEdit={canEdit}
        approval={{ state: approvalState, elevatedSteps: [] }}
        runsBasePath="/acme/workflows/wf-1"
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.patch).mockReset();
});

afterEach(cleanup);

describe("the plain-words sentences", () => {
  it("describes a simple rule from its trigger and its step", () => {
    expect(ruleSentence(editable())).toBe(`${TRIGGER}, then ${stepSentence(STEP)}.`);
    expect(ruleSentence(editable())).toContain("set status");
  });

  it("reads a branch as if, then, otherwise", () => {
    const rule = editable({
      steps: [
        {
          id: "b1",
          kind: "branch",
          conditions: { match: "any", items: [{ id: "c1", field: "status", op: "equals", value: "done" }] },
          then: [{ id: "w1", kind: "wait", duration: { amount: 2, unit: "days" } }],
          else: [],
        },
      ],
    });
    expect(ruleSentence(rule)).toBe(`${TRIGGER}, then if the status is Done, then wait 2 days, otherwise nothing.`);
  });

  it("reads a wait in days, hours or minutes, in the singular for one", () => {
    expect(waitSentence({ amount: 2, unit: "days" })).toBe("wait 2 days");
    expect(waitSentence({ amount: 1, unit: "hours" })).toBe("wait 1 hour");
    expect(stepSentence({ id: "w1", kind: "wait", duration: { amount: 30, unit: "minutes" } })).toBe("wait 30 minutes");
  });

  it("names the conditions of a rule as all or any", () => {
    const rule = editable({
      conditions: {
        match: "all",
        items: [
          { id: "c1", field: "status", op: "equals", value: "done" },
          { id: "c2", field: "priority", op: "equals", value: "high" },
        ],
      },
    });
    expect(ruleSentence(rule)).toBe(`${TRIGGER}, if the status is Done and the priority is High, then ${stepSentence(STEP)}.`);
  });

  it("spells out each condition by its field, operator and value, and names a project from the lookup", () => {
    const rule = editable({
      trigger: { type: "task.status_changed", config: { fromStatus: "in_review", toStatus: "done" } },
      conditions: {
        match: "all",
        items: [
          { id: "c1", field: "task.projectId", op: "is", value: "p1" },
          { id: "c2", field: "task.priority", op: "is", value: "HIGH" },
        ],
      },
      steps: [
        {
          id: "s1",
          kind: "action",
          type: "notification.send",
          config: { recipients: [{ kind: "creator" }], title: "Shipped: {{task.title}}" },
          stopOnError: true,
        },
      ],
    });
    const names = { project: (id: string) => (id === "p1" ? "Website" : undefined) };
    expect(ruleSentence(rule, names)).toBe(
      "When a task's status changes from In review to Done, if the project is Website and the priority is High, then notify the creator “Shipped: ‹task title›”.",
    );
  });

  it("keeps a neutral word for a project the lookup cannot name", () => {
    const rule = editable({
      trigger: { type: "task.status_changed", config: { toStatus: "done" } },
      conditions: { match: "all", items: [{ id: "c1", field: "task.projectId", op: "is", value: "p9" }] },
    });
    expect(ruleSentence(rule, { project: () => undefined })).toBe(
      `When a task's status changes to Done, if the project is a project, then ${stepSentence(STEP)}.`,
    );
  });

  it("spells out the first three conditions and then says how many more there are", () => {
    const rule = editable({
      conditions: {
        match: "all",
        items: [
          { id: "c1", field: "task.priority", op: "is", value: "HIGH" },
          { id: "c2", field: "task.status", op: "is", value: "done" },
          { id: "c3", field: "task.dueDate", op: "is_empty", value: null },
          { id: "c4", field: "task.title", op: "contains", value: "launch" },
          { id: "c5", field: "task.title", op: "contains", value: "press" },
        ],
      },
    });
    expect(ruleSentence(rule)).toBe(
      `${TRIGGER}, if the priority is High, the status is Done, the due date is empty and 2 more, then ${stepSentence(STEP)}.`,
    );
  });

  it("says why a rule is paused, in words", () => {
    expect(pausedText("owner_left")).toBe("Paused: the owner left");
    expect(pausedText(null)).toBeNull();
  });
});

describe("RuleSummaryList", () => {
  it("shows a simple rule's sentence and its on/off state", () => {
    renderList([editable()]);
    expect(screen.getByText(ruleSentence(editable()))).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Rule 1 on" }).getAttribute("aria-checked")).toBe("false");
  });

  it("marks a paused rule with the reason", () => {
    renderList([editable({ pausedReason: "owner_left" })]);
    expect(screen.getByText("Paused: the owner left")).toBeTruthy();
  });

  it("marks a rule saved before the rebuild as read-only, with its switch disabled", () => {
    const old: ReadOnlyRuleView = {
      id: "r9",
      needsConversion: true,
      isActive: true,
      pausedReason: null,
      consecutiveFailures: 0,
      nextRunAt: null,
      summary: "Saved before the workflow rebuild. Read-only until it is converted.",
    };
    renderList([old]);
    expect(screen.getByText(/Saved before the workflow rebuild/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Rule 1 on" }).hasAttribute("disabled")).toBe(true);
  });

  it("links each rule to its runs", () => {
    renderList([editable()]);
    expect(screen.getByRole("link", { name: "View runs" }).getAttribute("href")).toBe("/acme/workflows/wf-1/runs?ruleId=r1");
  });

  it("disables the switches when the person cannot edit", () => {
    renderList([editable()], false);
    expect(screen.getByRole("switch", { name: "Rule 1 on" }).hasAttribute("disabled")).toBe(true);
  });

  it("turns a rule on through the rule state route", async () => {
    vi.mocked(api.patch).mockResolvedValue({ ruleId: "r1", isActive: true, pausedReason: null });
    renderList([editable()]);
    fireEvent.click(screen.getByRole("switch", { name: "Rule 1 on" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/workflows/wf-1/rules/r1/state", { isActive: true }));
  });

  it("shows an approval that is still pending once for the workflow, in words", () => {
    renderList([editable(), editable({ id: "r2" })], true, "pending");
    expect(screen.getAllByText("Approval for this workflow: pending")).toHaveLength(1);
  });

  it("says a workflow with no rules has none", () => {
    renderList([]);
    expect(screen.getByText("This workflow has no rules yet.")).toBeTruthy();
  });
});
