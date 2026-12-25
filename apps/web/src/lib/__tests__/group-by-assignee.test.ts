// @vitest-environment node
/** Spec 086: a guest's list of people is short, but every task they see must still stand in a column. */
import { expect, it } from "vitest";
import { getGroupByConfig, groupTasksByField } from "../group-by";

it("an assignee who is not in the list of people gets a column", () => {
  const members = [{ id: "m1", userId: "u1", user: { id: "u1", name: "Lena", email: "lena@example.test" } }];
  const tasks = [
    { id: "t1", assigneeId: "u1", assignee: { id: "u1", name: "Lena" } },
    { id: "t2", assigneeId: "u2", assignee: { id: "u2", name: "Olaf" } },
    { id: "t3", assigneeId: "u3", assignee: { id: "u3", name: null } },
    { id: "t4", assigneeId: "u2", assignee: { id: "u2", name: "Olaf" } },
    { id: "t5", assigneeId: null },
  ];
  const config = getGroupByConfig("assignee", [], members, [], tasks);
  const groups = groupTasksByField(tasks, config);
  expect(config.columns.map(({ key, label }) => [label, groups.get(key)?.map((task) => task["id"])])).toEqual([
    ["Unassigned", ["t5"]],
    ["Lena", ["t1"]],
    ["Olaf", ["t2", "t4"]],
    ["Somebody", ["t3"]],
  ]);
});
