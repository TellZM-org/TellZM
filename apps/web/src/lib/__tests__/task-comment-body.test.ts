import { expect, it } from "vitest";
import { buildTaskCommentBody, taskCommentEditState } from "../task-comment-body";

const doc = (...content: unknown[]) => ({ type: "doc", content: [{ type: "paragraph", content }] });
const mention = { type: "mention", attrs: { kind: "user", id: "u1", label: "Ada Lovelace" } };

it("a comment with a mention keeps it when it is edited", () => {
  const edit = taskCommentEditState(doc(mention, { type: "text", text: " please look" }));
  expect(edit?.text).toBe("@Ada Lovelace please look");
  expect(JSON.stringify(buildTaskCommentBody(`${edit?.text} today`, edit?.picked ?? {}))).toContain('"id":"u1"');
});

it("a comment with parts the box cannot show is not offered for editing", () => {
  expect(taskCommentEditState("plain")).toEqual({ text: "plain", picked: {} });
  expect(taskCommentEditState(doc({ type: "text", text: "bold", marks: [{ type: "bold" }] }))).toBeNull();
  expect(taskCommentEditState({ type: "doc", content: [{ type: "bulletList", content: [] }] })).toBeNull();
  expect(taskCommentEditState(null)).toBeNull();
});
