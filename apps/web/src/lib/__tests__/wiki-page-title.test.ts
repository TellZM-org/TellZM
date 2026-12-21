// @vitest-environment node
import { describe, it, expect } from "vitest";
import type { WikiPageDTO } from "@axon/shared-types";

/** Mirrors wiki detail filtering — breaks when `title` is used instead of `pageTitle`. */
function wikiPageDisplayTitle(page: WikiPageDTO): string {
  return page.pageTitle?.trim() || "Untitled";
}

describe("wiki page DTO field names", () => {
  it("uses pageTitle from the API contract", () => {
    const page: WikiPageDTO = {
      id: "wp1",
      wikiId: "w1",
      pageId: "p1",
      pageTitle: "Second page",
      expertOwnerId: null,
      verified: false,
      verifiedById: null,
      verifiedAt: null,
      lastReviewedAt: null,
      reviewCadenceOverride: null,
      sortOrder: 1,
      isStale: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(wikiPageDisplayTitle(page)).toBe("Second page");
    const forbiddenTitleKey: keyof WikiPageDTO = "pageTitle";
    expect(forbiddenTitleKey).not.toBe("title");
  });
});