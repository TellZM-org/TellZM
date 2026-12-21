import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../../lib/api-client";
import type { RuleInput } from "../model";
import { TestPanel } from "../TestPanel";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

// The draft rule as the canvas holds it: unsaved, with an id the canvas gave it.
const TASK_RULE: RuleInput = {
  id: "r1",
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [],
  layout: {},
  isActive: false,
  runOnWorkflowChanges: false,
};

const SCHEDULE_RULE: RuleInput = {
  ...TASK_RULE,
  id: "r2",
  trigger: { type: "schedule", config: {} },
};

const TASK = { id: "t1", title: "Write report", status: "todo" };

function renderPanel(
  rules: RuleInput[],
  projectId: string | null = "p1",
  initialRuleKey: string | null = null,
  workspaceId: string | null = "ws-1",
) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TestPanel
        workflowId="wf-1"
        workspaceId={workspaceId}
        projectId={projectId}
        rules={rules}
        initialRuleKey={initialRuleKey}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

/** Picks the first task of the project in the task picker. */
async function pickTask() {
  fireEvent.click(screen.getByRole("combobox", { name: "Task to test against" }));
  fireEvent.click(await screen.findByRole("option", { name: /Write report/ }));
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.get).mockResolvedValue([TASK]);
});

afterEach(cleanup);

describe("running the test", () => {
  it("sends the unsaved rule and the chosen task, and writes nothing", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/test", {
        rule: TASK_RULE,
        item: { kind: "task", id: "t1" },
      }),
    );
    expect(await screen.findByText("Would run")).toBeDefined();
  });

  it("shows each condition and each step's would-fail reason", async () => {
    vi.mocked(api.post).mockResolvedValue({
      wouldRun: false,
      conditionResults: [{ field: "status", fieldLabel: "Status", op: "is", expected: "Done", actual: "Open", passed: false }],
      steps: [
        {
          stepId: "s1",
          type: "email.send",
          label: "Send email",
          status: "would_fail",
          plainReason: "The email step has no recipient",
        },
      ],
    });
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("Would not run")).toBeDefined();
    expect(screen.getByText("Status is Done")).toBeDefined();
    expect(screen.getByText("Actual: Open · Did not pass")).toBeDefined();
    expect(screen.getByText("Send email")).toBeDefined();
    expect(screen.getByText("Would fail")).toBeDefined();
    expect(screen.getByText("The email step has no recipient")).toBeDefined();
  });

  it("announces the result as a polite live region", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByRole("status", { name: "Test result" })).toBeDefined();
  });

  it("asks for a JSON sample, not an item, for a schedule trigger", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    renderPanel([SCHEDULE_RULE]);

    expect(screen.queryByRole("combobox", { name: "Task to test against" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/Sample event/), { target: { value: '{"data":{"day":"Mon"}}' } });
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/test", { rule: SCHEDULE_RULE, sample: { data: { day: "Mon" } } }),
    );
  });

  it("sends only the sample keys the API reads", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    renderPanel([SCHEDULE_RULE]);

    fireEvent.change(screen.getByLabelText(/Sample event/), { target: { value: '{"day":"Mon","changed":["status"]}' } });
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/test", { rule: SCHEDULE_RULE, sample: { changed: ["status"] } }),
    );
  });

  it("refuses a sample whose before is not an object", async () => {
    renderPanel([SCHEDULE_RULE]);

    fireEvent.change(screen.getByLabelText(/Sample event/), { target: { value: '{"before":"Open"}' } });
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText('"before" must be a JSON object.')).toBeDefined();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("says the rule is for another project when the answer carries no conditions", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: false, conditionResults: [], steps: [] });
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("Would not run")).toBeDefined();
    expect(screen.getByText(/for a different project/)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Conditions" })).toBeNull();
  });

  it("shows a would-succeed step's reason when the API gives one", async () => {
    vi.mocked(api.post).mockResolvedValue({
      wouldRun: true,
      conditionResults: [],
      steps: [
        { stepId: "s1", type: "task.set_status", label: "Set status", status: "would_succeed", plainReason: "Status becomes Done" },
        { stepId: "s2", type: "wait", label: "Wait 1 hour", status: "would_wait" },
      ],
    });
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("Status becomes Done")).toBeDefined();
    expect(screen.getByText("Would wait")).toBeDefined();
  });

  it("refuses a sample that is not valid JSON, without sending it", async () => {
    renderPanel([SCHEDULE_RULE]);

    fireEvent.change(screen.getByLabelText(/Sample event/), { target: { value: "{nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("The sample is not valid JSON.")).toBeDefined();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("asks for an item before it runs", async () => {
    renderPanel([TASK_RULE]);

    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("Choose an item to test against.")).toBeDefined();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("still takes a pasted task ID when the project is not known", async () => {
    const id = "cmxv0000000000000000000t9";
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    vi.mocked(api.get).mockResolvedValue([]);
    renderPanel([TASK_RULE], null);

    fireEvent.change(screen.getByRole("combobox", { name: "Task to test against" }), { target: { value: ` ${id} ` } });
    fireEvent.click(await screen.findByRole("option", { name: /Task ID/ }));
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    await waitFor(() => expect(JSON.stringify(vi.mocked(api.post).mock.calls)).toContain(`"${id}"`));
  });

  it("searches workspace tasks by title when the project is not known", async () => {
    vi.mocked(api.post).mockResolvedValue({ wouldRun: true, conditionResults: [], steps: [] });
    vi.mocked(api.get).mockImplementation((path: string) => {
      if (path.includes("/workspaces/ws-1/tasks?")) {
        return Promise.resolve([{ id: "t9", title: "Ship fix", status: "todo" }]);
      }
      return Promise.resolve([TASK]);
    });
    renderPanel([TASK_RULE], null);

    const input = screen.getByRole("combobox", { name: "Task to test against" });
    fireEvent.change(input, { target: { value: "Ship" } });
    fireEvent.click(await screen.findByRole("option", { name: /Ship fix/ }));
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/test", { rule: TASK_RULE, item: { kind: "task", id: "t9" } }),
    );
  });

  it("shows that the test is running, and disables the button", async () => {
    vi.mocked(api.post).mockReturnValue(new Promise(() => undefined));
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    const running = await screen.findByRole("button", { name: "Testing\u2026" });
    expect(running.hasAttribute("disabled")).toBe(true);
  });

  it("shows the error where the panel is when the test fails", async () => {
    vi.mocked(api.post).mockRejectedValue(new Error("The server is unavailable"));
    renderPanel([TASK_RULE]);

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));

    expect(await screen.findByText("The server is unavailable")).toBeDefined();
  });
});
