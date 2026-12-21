import { describe, expect, it } from "vitest";
import { commentExcerptOf, mentionedUserIdsOf } from "../comment-body.js";

describe("comment body helpers", () => {
  it("collects user mention ids from a Tiptap document", () => {
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: { id: "user-1", label: "Alex", kind: "user" },
            },
          ],
        },
      ],
    };
    expect(mentionedUserIdsOf(body)).toEqual(["user-1"]);
  });

  it("builds a plain excerpt with mention labels", () => {
    const excerpt = commentExcerptOf({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi " },
            { type: "mention", attrs: { id: "u1", label: "Sam", kind: "user" } },
          ],
        },
      ],
    });
    expect(excerpt).toBe("Hi @Sam");
  });
});