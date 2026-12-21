import { expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { invalidateProjectTaskQueries, invalidateTaskListQueries } from "../invalidate-project-task-queries";

function filled() {
  const client = new QueryClient();
  client.setQueryData(["tasks", "my-project"], [{ id: "t1", projectId: "p1" }]);
  client.setQueryData(["tasks", "p1"], [{ id: "t1", projectId: "p1" }]);
  client.setQueryData(["tasks", "other"], [{ id: "t9", projectId: "p9" }]);
  client.setQueryData(["tasks", "empty"], []);
  client.setQueryData(["sections", "my-project"], [{ id: "s1", projectId: "p1" }]);
  client.setQueryData(["sections", "other"], [{ id: "s9", projectId: "p9" }]);
  client.setQueryData(["project", "my-project"], { id: "p1" });
  client.setQueryData(["project", "other"], { id: "p9" });
  client.setQueryData(["pages", "my-project"], [{ id: "x", projectId: "p1" }]);
  const readAgain = () =>
    client.getQueryCache().getAll().filter((q) => q.state.isInvalidated).map((q) => q.queryKey.join("/")).sort();
  return { client, readAgain };
}

it("a change of a project reaches a board opened by the project's name", () => {
  const { client, readAgain } = filled();
  invalidateProjectTaskQueries(client, "p1");
  expect(readAgain()).toEqual(["project/my-project", "sections/my-project", "tasks/empty", "tasks/my-project", "tasks/p1"]);
});

it("a change of a task reaches the lists that show it", () => {
  const { client, readAgain } = filled();
  invalidateTaskListQueries(client, "t9");
  expect(readAgain()).toEqual(["tasks/other"]);
});
