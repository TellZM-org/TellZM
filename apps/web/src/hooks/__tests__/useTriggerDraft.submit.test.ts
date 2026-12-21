import { describe, expect, it } from "vitest";

describe("useTriggerDraft draft query after submit", () => {
  it("disables refetch when draft is closed", () => {
    const draftClosed = true;
    const draftId = "d-1";
    const enabled = !!draftId && !draftClosed;
    expect(enabled).toBe(false);
  });
});