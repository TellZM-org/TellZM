import { describe, expect, it } from "vitest";
import { namesFrom } from "../useRuleNames";

describe("namesFrom", () => {
  const projects = [{ id: "p1", name: "Website" }];
  const members = [
    { status: "active", user: { id: "u1", name: "Ana", email: "ana@example.com" } },
    { status: "active", user: { id: "u2", name: null, email: "bo@example.com" } },
    { status: "pending", user: { id: "u3", name: "Cy", email: "cy@example.com" } },
  ];

  it("names a project by its id, and says nothing for an id it does not have", () => {
    const names = namesFrom(projects, members);
    expect(names.project?.("p1")).toBe("Website");
    expect(names.project?.("missing")).toBeUndefined();
  });

  it("names only the people who are in the workspace now, falling back to the email", () => {
    const names = namesFrom(projects, members);
    expect(names.member?.("u1")).toBe("Ana");
    expect(names.member?.("u2")).toBe("bo@example.com");
    expect(names.member?.("u3")).toBeUndefined();
  });

  it("names nothing before the lists load", () => {
    const names = namesFrom(undefined, undefined);
    expect(names.project?.("p1")).toBeUndefined();
    expect(names.member?.("u1")).toBeUndefined();
  });
});
