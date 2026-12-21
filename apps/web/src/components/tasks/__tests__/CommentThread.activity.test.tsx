import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { qk } from "../../../lib/queryKeys";
import type { TaskActivityEntry } from "../../../hooks/useTaskActivity";
import { CommentThread } from "../CommentThread";

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

function entry(overrides: Partial<TaskActivityEntry>): TaskActivityEntry {
  return {
    id: "a1",
    type: "created",
    before: null,
    after: null,
    actorId: "u1",
    actor: { id: "u1", name: "Dana", email: "dana@example.com", avatarUrl: null },
    createdAt: "2026-12-16T10:00:00.000Z",
    ...overrides,
  };
}

/** Renders the thread on the Activity tab, with the full activity answered by `entries`. */
function renderActivity(entries: TaskActivityEntry[]) {
  // The first GET is the comments list (fired on mount); the second is the activity (fired by the tab).
  vi.mocked(api.get).mockResolvedValueOnce([]).mockResolvedValueOnce(entries);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CommentThread taskId="t1" activity={entries} currentUserId="u1" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Activity/ }));
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
});

afterEach(cleanup);

describe("a workflow's change in the activity", () => {
  it("reads as the action by the workflow, with the workflow's name", async () => {
    renderActivity([
      entry({ id: "a1", type: "created", actor: null, workflow: { id: "wf-1", name: "Nightly sweep" } }),
    ]);

    const name = await screen.findByText("Nightly sweep");
    expect(name.parentElement?.textContent).toBe("created this task by workflow Nightly sweep");
  });

  it("says a deleted workflow made the change when its name is gone", async () => {
    renderActivity([
      entry({ id: "a2", type: "status_changed", before: "Open", after: "Done", actor: null, workflow: { id: "wf-2", name: null } }),
    ]);

    expect(await screen.findByText("changed status: Open → Done by a deleted workflow")).toBeDefined();
    expect(screen.queryByText("by workflow")).toBeNull();
  });

  it("does not show the person's name on a workflow's change", async () => {
    renderActivity([
      entry({ id: "a3", type: "created", workflow: { id: "wf-1", name: "Nightly sweep" } }),
    ]);

    await screen.findByText("Nightly sweep");
    expect(screen.queryByText("Dana")).toBeNull();
  });
});

describe("a comment write refreshes the activity as well as the comments", () => {
  const COMMENT = {
    id: "c1",
    body: "First",
    isEdited: false,
    createdAt: "2026-12-16T10:00:00.000Z",
    author: { id: "u1", name: "Dana", avatarUrl: null },
  };

  /** The thread over a client whose invalidations are recorded. The comment is Dana's, so Edit and Delete show. */
  function renderThread() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    vi.mocked(api.get).mockResolvedValue([COMMENT]);
    render(
      <QueryClientProvider client={client}>
        <CommentThread taskId="t1" activity={[]} currentUserId="u1" />
      </QueryClientProvider>,
    );
    return { invalidate };
  }

  beforeEach(() => {
    vi.mocked(api.post).mockReset();
    vi.mocked(api.patch).mockReset();
    vi.mocked(api.delete).mockReset();
  });

  it("creating a comment refreshes the comments and the activity log", async () => {
    vi.mocked(api.post).mockResolvedValue({});
    const { invalidate } = renderThread();
    const box = await screen.findByPlaceholderText(/Write a comment/i);

    fireEvent.change(box, { target: { value: "Looks good" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/tasks/t1/comments", { body: "Looks good" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskActivity("t1") }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskComments("t1") });
  });

  it("editing a comment refreshes the comments and the activity log", async () => {
    vi.mocked(api.patch).mockResolvedValue({});
    const { invalidate } = renderThread();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("First"), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/tasks/t1/comments/c1", { body: "Changed" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskActivity("t1") }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskComments("t1") });
  });

  it("deleting a comment refreshes the comments and the activity log", async () => {
    vi.mocked(api.delete).mockResolvedValue({});
    const { invalidate } = renderThread();
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/tasks/t1/comments/c1"));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskActivity("t1") }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: qk.taskComments("t1") });
  });

  it("a failed write refreshes neither the comments nor the activity log", async () => {
    vi.mocked(api.delete).mockRejectedValue(new Error("network"));
    const { invalidate } = renderThread();
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: qk.taskActivity("t1") });
  });
});

describe("a person's change in the activity", () => {
  it("still shows the person and what they did, with no workflow wording", async () => {
    renderActivity([
      entry({ id: "a4", type: "status_changed", before: "Open", after: "Done", workflow: null }),
    ]);

    expect(await screen.findByText("Dana")).toBeDefined();
    expect(screen.getByText("changed status: Open → Done")).toBeDefined();
    expect(screen.queryByText(/by workflow/)).toBeNull();
    expect(screen.queryByText(/deleted workflow/)).toBeNull();
  });

  it("treats an entry with no workflow field as a person's change", async () => {
    renderActivity([entry({ id: "a5", type: "created" })]);

    expect(await screen.findByText("Dana")).toBeDefined();
    expect(screen.getByText("created this task")).toBeDefined();
  });
});
