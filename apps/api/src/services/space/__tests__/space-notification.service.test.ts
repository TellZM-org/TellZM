/**
 * Recipient-resolution tests for space post notifications.
 *
 * Prisma, the dispatcher, and the access check are all mocked — what's under
 * test is who gets told what, not delivery.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const dispatchNotification = vi.fn();
const checkSpaceAccess = vi.fn();

vi.mock("../../notification-dispatcher.service.js", () => ({
  dispatchNotification: (...args: unknown[]) => dispatchNotification(...args),
}));
vi.mock("../space-role.service.js", () => ({
  checkSpaceAccess: (...args: unknown[]) => checkSpaceAccess(...args),
}));

const {
  assigneeIdsFrom,
  notifyEntryCreated,
  notifyEntryUpdated,
  notifyCommentAdded,
} = await import("../space-notification.service.js");

const TITLE_FIELD = { id: "f_title", name: "Title", type: "text", isPrimary: true } as const;
const ASSIGNEE_FIELD = { id: "f_assignee", name: "Assignee", type: "user", isPrimary: false } as const;
const REVIEWER_FIELD = { id: "f_reviewer", name: "Reviewer", type: "user", isPrimary: false } as const;

/** Minimal prisma double covering only what the service reads. */
function makePrisma(opts: {
  values: Record<string, unknown>;
  createdById?: string;
  followers?: string[];
  /** Users with a recent `space_entry_updated` row — drives the quiet window. */
  recentlyNotified?: string[];
}) {
  return {
    notification: {
      findMany: vi
        .fn()
        .mockResolvedValue((opts.recentlyNotified ?? []).map((userId) => ({ userId }))),
    },
    space: {
      findFirst: vi.fn().mockResolvedValue({
        id: "sp1",
        name: "Design",
        workspaceId: "ws1",
        workspace: { slug: "acme" },
      }),
    },
    baseRecord: {
      findFirst: vi.fn().mockResolvedValue({
        id: "e1",
        createdById: opts.createdById ?? "author",
        values: opts.values,
        table: { fields: [TITLE_FIELD, ASSIGNEE_FIELD, REVIEWER_FIELD] },
      }),
    },
    spaceFollow: {
      findMany: vi.fn().mockResolvedValue((opts.followers ?? []).map((userId) => ({ userId }))),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({ name: "Ada", email: "ada@example.com" }),
    },
  } as never;
}

/** [userId, typeKey] pairs the dispatcher was asked to send. */
function sent(): Array<[string, string]> {
  return dispatchNotification.mock.calls.map((c) => {
    const args = c[1] as { userId: string; typeKey: string };
    return [args.userId, args.typeKey];
  });
}

beforeEach(() => {
  dispatchNotification.mockReset().mockResolvedValue(undefined);
  checkSpaceAccess.mockReset().mockResolvedValue(true);
});

describe("assigneeIdsFrom", () => {
  it("reads the { userId } cell shape", () => {
    expect(
      assigneeIdsFrom([ASSIGNEE_FIELD], { [ASSIGNEE_FIELD.id]: { userId: "u1" } } as never),
    ).toEqual(["u1"]);
  });

  it("tolerates a bare id and a list, and de-duplicates", () => {
    const ids = assigneeIdsFrom([ASSIGNEE_FIELD, REVIEWER_FIELD], {
      [ASSIGNEE_FIELD.id]: "u1",
      [REVIEWER_FIELD.id]: [{ userId: "u2" }, { userId: "u1" }],
    } as never);
    expect(ids.sort()).toEqual(["u1", "u2"]);
  });

  it("ignores non-user fields and empty cells", () => {
    expect(
      assigneeIdsFrom([TITLE_FIELD, ASSIGNEE_FIELD], {
        [TITLE_FIELD.id]: "Some title",
        [ASSIGNEE_FIELD.id]: null,
      } as never),
    ).toEqual([]);
  });
});

describe("notifyEntryCreated", () => {
  it("notifies assignees but never the creator", async () => {
    const prisma = makePrisma({
      values: { [ASSIGNEE_FIELD.id]: { userId: "u1" }, [REVIEWER_FIELD.id]: { userId: "actor" } },
    });
    await notifyEntryCreated(prisma, { spaceId: "sp1", entryId: "e1", actorId: "actor" });
    expect(sent()).toEqual([["u1", "space_entry_assigned"]]);
  });

  it("stays silent when nobody is assigned", async () => {
    const prisma = makePrisma({ values: { [TITLE_FIELD.id]: "Just a post" } });
    await notifyEntryCreated(prisma, { spaceId: "sp1", entryId: "e1", actorId: "actor" });
    expect(dispatchNotification).not.toHaveBeenCalled();
  });

  it("drops a recipient who cannot see the space", async () => {
    checkSpaceAccess.mockResolvedValue(false);
    const prisma = makePrisma({ values: { [ASSIGNEE_FIELD.id]: { userId: "outsider" } } });
    await notifyEntryCreated(prisma, { spaceId: "sp1", entryId: "e1", actorId: "actor" });
    expect(dispatchNotification).not.toHaveBeenCalled();
  });
});

describe("notifyEntryUpdated", () => {
  it("tells the new assignee they were assigned and everyone else it changed", async () => {
    const prisma = makePrisma({
      values: { [ASSIGNEE_FIELD.id]: { userId: "existing" }, [REVIEWER_FIELD.id]: { userId: "fresh" } },
      createdById: "author",
      followers: ["watcher"],
    });
    await notifyEntryUpdated(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      previousValues: { [ASSIGNEE_FIELD.id]: { userId: "existing" } } as never,
      changedFieldIds: [REVIEWER_FIELD.id],
    });
    expect(sent().sort()).toEqual(
      [
        ["author", "space_entry_updated"],
        ["existing", "space_entry_updated"],
        ["fresh", "space_entry_assigned"],
        ["watcher", "space_entry_updated"],
      ].sort(),
    );
  });

  it("suppresses a repeat 'updated' ping inside the quiet window, but still assigns", async () => {
    const prisma = makePrisma({
      values: { [ASSIGNEE_FIELD.id]: { userId: "existing" }, [REVIEWER_FIELD.id]: { userId: "fresh" } },
      createdById: "author",
      followers: ["watcher"],
      recentlyNotified: ["author", "existing", "watcher", "fresh"],
    });
    await notifyEntryUpdated(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      previousValues: { [ASSIGNEE_FIELD.id]: { userId: "existing" } } as never,
      changedFieldIds: [REVIEWER_FIELD.id],
    });
    expect(sent()).toEqual([["fresh", "space_entry_assigned"]]);
  });

  it("names the changed fields in the body", async () => {
    const prisma = makePrisma({ values: {}, createdById: "author" });
    await notifyEntryUpdated(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      previousValues: {},
      changedFieldIds: [TITLE_FIELD.id],
    });
    const args = dispatchNotification.mock.calls[0]?.[1] as { body: string };
    expect(args.body).toContain("Title");
  });
});

describe("notifyCommentAdded", () => {
  it("prefers the mention notification over the comment one", async () => {
    const prisma = makePrisma({
      values: { [ASSIGNEE_FIELD.id]: { userId: "assignee" } },
      createdById: "author",
      followers: ["watcher"],
    });
    await notifyCommentAdded(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      commentId: "c1",
      text: "hey @Assignee take a look",
      // The assignee is also mentioned — they must get exactly one notification.
      mentionedUserIds: ["assignee"],
    });
    expect(sent().sort()).toEqual(
      [
        ["assignee", "space_mention"],
        ["author", "space_comment_added"],
        ["watcher", "space_comment_added"],
      ].sort(),
    );
  });

  it("truncates a long comment in the notification body", async () => {
    const prisma = makePrisma({ values: {}, createdById: "author" });
    await notifyCommentAdded(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      commentId: "c1",
      text: "x".repeat(500),
      mentionedUserIds: [],
    });
    const args = dispatchNotification.mock.calls[0]?.[1] as { body: string };
    expect(args.body.length).toBeLessThanOrEqual(201);
    expect(args.body.endsWith("…")).toBe(true);
  });

  it("includes a deep link to the entry", async () => {
    const prisma = makePrisma({ values: {}, createdById: "author" });
    await notifyCommentAdded(prisma, {
      spaceId: "sp1",
      entryId: "e1",
      actorId: "actor",
      commentId: "c1",
      text: "hi",
      mentionedUserIds: [],
    });
    const args = dispatchNotification.mock.calls[0]?.[1] as { data: { url: string } };
    expect(args.data.url).toContain("/acme/spaces/sp1?entry=e1");
  });
});
