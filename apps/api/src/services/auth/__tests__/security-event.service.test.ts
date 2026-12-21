import { describe, it, expect, vi, afterEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  recordSecurityEvent,
  readLogRetentionDays,
} from "../security-event.service.js";

describe("security-event.service", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("records allowed types without secret fields", async () => {
    await recordSecurityEvent(prisma, {
      type: "sign_in_blocked_too_many_attempts",
      actorId: null,
      subjectUserId: null,
      ipAddress: "198.51.100.2",
    });
    const row = await prisma.securityEvent.findFirst();
    expect(row?.type).toBe("sign_in_blocked_too_many_attempts");
    expect(row).toMatchObject({
      actorId: null,
      subjectUserId: null,
      ipAddress: "198.51.100.2",
    });
  });

  it("reads LOG_RETENTION_DAYS", () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    expect(readLogRetentionDays()).toBe(30);
  });
});
