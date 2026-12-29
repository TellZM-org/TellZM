/** Spec 088: a refused change is taken back, and only this change. */
import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { moveTaskInLists, patchTaskInLists } from "../task-lists";

const KEY = ["tasks", "p", "roots"];
const row = (id: string, more = {}) => ({ id, status: "todo", priority: "LOW", sectionId: "s1", sortOrder: 1, ...more });
function lists() {
  const client = new QueryClient();
  client.setQueryData(KEY, [row("a"), row("b", { sectionId: "s2", sortOrder: 2 }), row("c", { sortOrder: 3 })]);
  const now = () => client.getQueryData<ReturnType<typeof row>[]>(KEY)!;
  return { client, now, one: (id: string) => now().find((task) => task.id === id)! };
}

it("two changes at once: the refused one goes back, the accepted one stays, in either order", () => {
  const { client, one } = lists();
  const refused = patchTaskInLists(client, "a", { status: "done" });
  patchTaskInLists(client, "b", { priority: "HIGH" });
  patchTaskInLists(client, "a", { priority: "URGENT" });
  refused();
  expect(one("a")).toMatchObject({ status: "todo", priority: "URGENT" });
  expect(one("b").priority).toBe("HIGH");
});

it("does not take back what somebody wrote since", () => {
  const { client, one } = lists();
  const refused = patchTaskInLists(client, "a", { status: "done" });
  patchTaskInLists(client, "a", { status: "in_progress" });
  refused();
  expect(one("a").status).toBe("in_progress");
});

it("a refused move goes back to its section and place, and the change beside it stays", () => {
  const { client, now, one } = lists();
  const refused = moveTaskInLists(client, "a", { sectionId: "s2" }, { taskId: "b", side: "after" });
  expect(now().map((task) => task.id)).toEqual(["b", "a", "c"]);
  expect(one("a")).toMatchObject({ sectionId: "s2", sortOrder: 2 });
  patchTaskInLists(client, "a", { priority: "URGENT" });
  patchTaskInLists(client, "b", { status: "done" });
  refused();
  expect(now().map((task) => task.id)).toEqual(["a", "b", "c"]);
  expect(one("a")).toMatchObject({ sectionId: "s1", sortOrder: 1, priority: "URGENT" });
  expect(one("b").status).toBe("done");
});
