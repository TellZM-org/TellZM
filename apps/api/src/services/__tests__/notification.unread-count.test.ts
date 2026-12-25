import { describe, it, expect, vi } from "vitest";
import { getNotifications } from "../notification.service.js";

describe("getNotifications unreadCount meta", () => {
  it("returns total unread count independent of limit", async () => {
    const prisma = {
      notification: {
        findMany: vi.fn().mockResolvedValue([
          { id: "n1", userId: "u1", isRead: false, data: null, workspaceId: null, projectId: null, taskId: null },
        ]),
        count: vi.fn().mockResolvedValue(4),
      },
    };
    const result = await getNotifications(prisma as never, "u1", { unreadOnly: true, limit: 1 });
    expect(result.meta.unreadCount).toBe(4);
    expect(prisma.notification.count).toHaveBeenCalledWith({
      where: { userId: "u1", isRead: false },
    });
  });
});