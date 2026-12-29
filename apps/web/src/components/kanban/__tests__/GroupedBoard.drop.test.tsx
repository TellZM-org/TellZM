import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DragEndEvent } from "@dnd-kit/core";
import { rightsAnswer } from "../../../__tests__/work-rights";
import { WorkAccess } from "../../access/ViewOnly";
import { GroupedBoard } from "../GroupedBoard";

const h = vi.hoisted(() => ({ drop: null as ((event: unknown) => void) | null, columns: [] as unknown[], post: vi.fn(), patch: vi.fn(), rights: undefined as unknown }));
vi.mock("@dnd-kit/core", async (original) => {
  const real = await original<typeof import("@dnd-kit/core")>();
  return {
    ...real,
    DndContext: (props: Parameters<typeof real.DndContext>[0]) => {
      h.drop = props.onDragEnd as typeof h.drop;
      return <real.DndContext {...props} />;
    },
    useDroppable: (args: Parameters<typeof real.useDroppable>[0]) => {
      h.columns.push(args.data);
      return real.useDroppable(args);
    },
  };
});
vi.mock("../../../lib/api-client", async (original) => ({ ...(await original<object>()), api: { post: h.post, patch: h.patch, get: async (path: string) => (path.endsWith("/my-capabilities") ? h.rights : { id: "me", name: "Me" }) } }));
vi.mock("../TaskCard", () => ({ TaskCard: ({ task }: { task: { title: string } }) => <p data-testid="card">{task.title}</p> }));

const task = (id: string, status: string) => ({ id, title: id, status, projectId: "p", sortOrder: 0 });
const tasks = [task("a", "todo"), task("b", "todo"), task("c", "todo"), task("d", "done")];

function open() {
  const client = new QueryClient();
  client.setQueryData(["tasks", "p"], tasks);
  render(
    <QueryClientProvider client={client}>
      <GroupedBoard tasks={tasks} groupBy="status" sections={[]} members={[]} customFields={[]} hideEmptyColumns={false} viewId="v" projectId="p" defaultSectionId={null} />
    </QueryClientProvider>,
  );
  const drop = (moved: string, over: string, data: unknown) =>
    act(async () => h.drop?.({ active: { id: moved, rect: { current: { translated: null } } }, over: { id: over, rect: { top: 0, height: 10 }, data: { current: data } } } as unknown as DragEndEvent));
  return { drop, shown: () => client.getQueryData<typeof tasks>(["tasks", "p"])?.map(({ id }) => id).join("") };
}

beforeEach(() => {
  h.post.mockReset().mockResolvedValue({ id: "x" });
  h.patch.mockReset().mockResolvedValue({ id: "x" });
  h.columns = [];
});
afterEach(cleanup);

it("a card stays where it was dropped in its column, at once on the screen", async () => {
  const { drop, shown } = open();
  await drop("c", "a", { type: "TASK", task: tasks[0] });
  expect(h.post).toHaveBeenCalledWith("/tasks/c/move", expect.objectContaining({ nextTo: { taskId: "a", side: "before" } }));
  expect(h.patch).not.toHaveBeenCalled();
  expect(shown()).toBe("cabd");
});

it("dropped beside a card of another column it takes both its place and its value", async () => {
  const { drop } = open();
  await drop("a", "d", { type: "TASK", task: tasks[3] });
  expect(h.post).toHaveBeenCalledWith("/tasks/a/move", expect.objectContaining({ nextTo: { taskId: "d", side: "before" } }));
  expect(h.patch).toHaveBeenCalledWith("/tasks/a", { status: "done" });
});

it("an empty column takes a card", async () => {
  const { drop } = open();
  expect(h.columns).toContainEqual({ type: "GROUPED_COLUMN", columnKey: "in_progress" });
  await drop("a", "group:in_progress", { type: "GROUPED_COLUMN", columnKey: "in_progress" });
  expect(h.patch).toHaveBeenCalledWith("/tasks/a", { status: "in_progress" });
});

it("a task given away by a drop sends no place: whoever changes only their own tasks lost it with the change", async () => {
  const client = new QueryClient();
  const person = (id: string) => ({ id: `m-${id}`, userId: id, user: { id, name: id, email: `${id}@example.test` } });
  const mine = { ...task("a", "todo"), assigneeId: "me", creatorId: "l", parentTaskId: null };
  const hers = { ...task("b", "todo"), assigneeId: "l", creatorId: "l", parentTaskId: null };
  h.rights = rightsAnswer({ edit_tasks: "own", create_tasks: false });
  render(
    <QueryClientProvider client={client}>
      <WorkAccess workspaceId="w1">
        <GroupedBoard tasks={[mine, hers]} groupBy="assignee" sections={[]} members={[person("me"), person("l")]} customFields={[]} hideEmptyColumns={false} viewId="v" projectId="p" defaultSectionId={null} />
      </WorkAccess>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByLabelText(/^Add a task/)).toBeNull()); // the rights are here
  await act(async () => h.drop?.({ active: { id: "a", rect: { current: { translated: null } } }, over: { id: "b", rect: { top: 0, height: 10 }, data: { current: { type: "TASK", task: hers } } } }));
  expect(h.patch).toHaveBeenCalledWith("/tasks/a", { assigneeId: "l" });
  expect(h.post).not.toHaveBeenCalled();
});
