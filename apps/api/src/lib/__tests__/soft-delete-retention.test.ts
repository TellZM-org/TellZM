import { describe, expect, it } from "vitest";
import { daysUntilPurge, PURGE_DAYS_AFTER_CUTOVER, PURGE_DAYS_BEFORE_CUTOVER } from "../soft-delete-retention.js";

describe("daysUntilPurge", () => {
  const cutOver = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-01-15T00:00:00Z");

  it("shows 30 days before the purge worker has recorded a cutover", () => {
    const deletedAt = new Date("2026-01-10T00:00:00Z");
    expect(daysUntilPurge(deletedAt, null, now)).toBe(
      PURGE_DAYS_AFTER_CUTOVER - Math.round((now.getTime() - deletedAt.getTime()) / (24 * 60 * 60 * 1000)),
    );
  });

  it("keeps 90 days for rows deleted before the environment cutover", () => {
    const deletedAt = new Date("2025-12-01T00:00:00Z");
    expect(daysUntilPurge(deletedAt, cutOver, now)).toBe(
      PURGE_DAYS_BEFORE_CUTOVER - Math.round((now.getTime() - deletedAt.getTime()) / (24 * 60 * 60 * 1000)),
    );
  });

  it("shows 30 days for rows deleted on or after cutover", () => {
    const deletedAt = new Date("2026-01-05T00:00:00Z");
    expect(daysUntilPurge(deletedAt, cutOver, now)).toBe(
      PURGE_DAYS_AFTER_CUTOVER - Math.round((now.getTime() - deletedAt.getTime()) / (24 * 60 * 60 * 1000)),
    );
  });
});