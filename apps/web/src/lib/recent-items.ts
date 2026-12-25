import { api } from "./api-client";
import { isClosedAnswer } from "./closed-answer";
import { apiPath } from "./api-path";

/**
 * What a person opened last from the command palette, kept in the browser for each person and workspace. The names of
 * projects and tasks stay there after access ended, so an entry is shown only after the server gave it out again
 * (spec 086).
 */
export type RecentItem = {
  id: string;
  type: "task" | "project" | "page" | "template" | "action" | "member" | "form-process-instance" | "help";
  title: string;
  subtitle?: string;
  url: string;
};

const MOST = 5;
/** Until spec 086: one list for everybody who used this browser. */
const OLD_KEY = "axon-recent-items";

function keyOf(userId: string, workspaceId: string): string {
  return `${OLD_KEY}:${userId}:${workspaceId}`;
}

function read(userId: string, workspaceId: string): RecentItem[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(keyOf(userId, workspaceId)) ?? "[]");
    return Array.isArray(stored) ? (stored as RecentItem[]).slice(0, MOST) : [];
  } catch {
    return [];
  }
}

function write(userId: string, workspaceId: string, items: RecentItem[]): void {
  try {
    localStorage.setItem(keyOf(userId, workspaceId), JSON.stringify(items.slice(0, MOST)));
    localStorage.removeItem(OLD_KEY);
  } catch {
    // No storage in this browser: nothing is remembered.
  }
}

export function rememberItem(userId: string, workspaceId: string, item: RecentItem): void {
  write(userId, workspaceId, [item, ...read(userId, workspaceId).filter((known) => known.id !== item.id)]);
}

function addressOf(item: RecentItem): string | null {
  switch (item.type) {
    case "project":
      return apiPath`/projects/${item.id}`;
    case "task":
      return apiPath`/tasks/${item.id}`;
    case "page":
      return apiPath`/pages/${item.id}`;
    case "form-process-instance":
      return apiPath`/form-process-instances/${item.id}`;
    default:
      return null;
  }
}

/** The remembered entries that are open to the person now. Closed and deleted ones are forgotten. */
export async function openRecentItems(userId: string, workspaceId: string): Promise<RecentItem[]> {
  const checked = await Promise.all(
    read(userId, workspaceId).map(async (item) => {
      const address = addressOf(item);
      if (address === null) return { item, open: true, gone: false };
      try {
        await api.get(address);
        return { item, open: true, gone: false };
      } catch (error) {
        // Without an answer nobody knows: not shown now, and kept for the next time.
        return { item, open: false, gone: isClosedAnswer(error) };
      }
    }),
  );
  const gone = new Set(checked.filter((entry) => entry.gone).map((entry) => entry.item.id));
  if (gone.size > 0) write(userId, workspaceId, read(userId, workspaceId).filter((item) => !gone.has(item.id)));
  return checked.filter((entry) => entry.open).map((entry) => entry.item);
}
