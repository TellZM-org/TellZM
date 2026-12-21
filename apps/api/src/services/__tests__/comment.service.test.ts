import { describe, expect, it } from "vitest";
import { mentionedUserIdsOf } from "../comment-body.js";

describe("mentionedUserIdsOf", () => {
  it("collects user mention ids from a Tiptap document", () => {
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi " },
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

  it("ignores mentions without a user id and non-user kinds", () => {
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { id: "page-9", kind: "page" } },
            { type: "mention", attrs: { label: "No id" } },
          ],
        },
      ],
    };
    expect(mentionedUserIdsOf(body)).toEqual([]);
  });
});
