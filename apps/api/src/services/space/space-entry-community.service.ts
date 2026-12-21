/**
 * Community data (votes, comments, reactions) for space entries.
 *
 * The space entry list UI reads these off each entry's `values` map under
 * `__`-prefixed keys — see the SpaceDetailPage entry row, which does
 * `entry.values["__voteScore"] ?? 0`. Nothing populated them, so every entry
 * rendered a permanent score of 0 and the vote buttons appeared dead: the
 * POST /vote succeeded, the list refetched, and the score came back absent
 * again.
 *
 * The `__` prefix is deliberate and load-bearing. `validateValuesAgainstFields`
 * skips `__`-prefixed keys, so these enrichment values never collide with the
 * table's real fields and never trip content-type validation on a later write.
 */
import type { PrismaClient } from "@prisma/client";
import type { FieldValue, ProjectedRecord } from "@axon/shared-types";

/**
 * `__reactionCounts` is a `Record<string, number>` and `__userNames` a
 * `Record<string, string>`, neither of which `FieldValue` admits — so an
 * enriched entry is genuinely not a plain `ProjectedRecord` and is typed as
 * such rather than forced through a cast.
 */
export type CommunityValue =
  | FieldValue
  | Record<string, number>
  | Record<string, string>
  // 062 — `__publicSubmission`, the marker attached beside the creator.
  | { formName: string | null };

export type EnrichedRecord = Omit<ProjectedRecord, "values"> & {
  values: Record<string, CommunityValue>;
};

export type CommunityData = {
  voteScore: number;
  userVote: "up" | "down" | null;
  commentCount: number;
  reactionCounts: Record<string, number>;
  userReactions: string[];
};

export type AssigneeInfo = { name: string; email: string };

/**
 * The entry card only has room for one assignee chip, so a record with more
 * than one person-type field just surfaces whichever is found first — the
 * common case is a single "assignee" field per table.
 */
/**
 * Read the assigned user id out of ONE known field.
 *
 * This used to scan every value looking for the first object with a `userId`,
 * which depends on the insertion order of the values JSON. The client resolves
 * the assignee as the first `user`-typed field in position order, so with two
 * user-typed fields on a table the two halves could disagree and the card could
 * show a name taken from a different field than the one it was displaying.
 * The caller now resolves the field the same way the client does and passes it
 * in, so both halves agree by construction.
 */
function readAssignedUserId(
  values: Record<string, CommunityValue>,
  assigneeFieldId: string,
): string | null {
  const value = values[assigneeFieldId];
  if (value && typeof value === "object" && !Array.isArray(value) && "userId" in value) {
    const userId = (value as { userId?: unknown }).userId;
    if (typeof userId === "string") return userId;
  }
  return null;
}

/**
 * The assignee field for a table: the first `user`-typed field in position
 * order. Mirrors resolveEntryFieldRoles on the web side, which walks the
 * fields array the API already returns ordered by position.
 */
async function resolveAssigneeFieldId(
  prisma: PrismaClient,
  tableId: string,
): Promise<string | null> {
  const field = await prisma.baseField.findFirst({
    where: { tableId, type: "user", deletedAt: null },
    orderBy: { position: "asc" },
    select: { id: true },
  });
  return field?.id ?? null;
}

/**
 * EVERY user-typed field on the table, not just the first.
 *
 * `__assigneeName` only ever covered the first one, so a space with a second
 * user field ("Reviewer", "Owner") returned a bare id for it — unreadable
 * wherever the raw values are consumed.
 */
async function resolveUserFieldIds(
  prisma: PrismaClient,
  tableId: string,
): Promise<string[]> {
  const fields = await prisma.baseField.findMany({
    where: { tableId, type: "user", deletedAt: null },
    orderBy: { position: "asc" },
    select: { id: true },
  });
  return fields.map((f) => f.id);
}

/**
 * Resolve every distinct assignee user id across the page's records in one
 * query. Never one query per entry.
 */
/**
 * The resolved assignee field for the page's table, plus the users referenced
 * by it. Carrying the field id alongside the names means the attach step reads
 * the SAME field the load step resolved, instead of re-deriving it.
 */
export type AssigneeLookup = {
  names: Map<string, AssigneeInfo>;
  assigneeFieldId: string | null;
  /** Every user-typed field, so all of them can be named — not just the
   *  first, which is all `assigneeFieldId` ever covered. */
  userFieldIds: string[];
};

const EMPTY_ASSIGNEE_LOOKUP: AssigneeLookup = { names: new Map(), assigneeFieldId: null, userFieldIds: [] };

/**
 * Resolve, in ONE user query, every person referenced by the page: assignees
 * (via the space's user field) and creators (via `createdById`).
 *
 * They share a query because they are the same table and the same page. Note
 * the early-returns are deliberately narrow — a space with no assignee field,
 * or with nobody assigned, still has creators, so bailing out on the assignee
 * checks alone would silently drop every "Created by".
 */
export async function loadEntryPeopleNames(
  prisma: PrismaClient,
  items: ProjectedRecord[],
): Promise<AssigneeLookup> {
  if (items.length === 0) return EMPTY_ASSIGNEE_LOOKUP;

  // Every entry in a space lives in the same table, so one lookup covers the page.
  const tableId = items[0]?.sourceRef.id;
  const assigneeFieldId = tableId ? await resolveAssigneeFieldId(prisma, tableId) : null;
  const userFieldIds = tableId ? await resolveUserFieldIds(prisma, tableId) : [];

  const ids = new Set<string>();
  for (const item of items) {
    // Every user field, so a second or third one is named too.
    for (const fieldId of userFieldIds) {
      const userId = readAssignedUserId(item.values, fieldId);
      if (userId) ids.add(userId);
    }
    if (item.createdById) ids.add(item.createdById);
  }
  if (ids.size === 0) return { names: new Map(), assigneeFieldId, userFieldIds };

  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true, email: true },
  });

  const names = new Map<string, AssigneeInfo>();
  for (const u of users) names.set(u.id, { name: u.name ?? u.email, email: u.email });
  return { names, assigneeFieldId, userFieldIds };
}

/**
 * Attach `__assigneeName` and `__createdByName` to each entry whose people we
 * were able to resolve. An unresolved id (e.g. a deleted user) leaves the key
 * absent rather than writing a placeholder, so the UI keeps its own fallback.
 */
export function attachEntryPeopleNames(
  items: EnrichedRecord[],
  lookup: AssigneeLookup,
): EnrichedRecord[] {
  const { names, assigneeFieldId, userFieldIds } = lookup;
  // 062 FR-007a — the public-submission marker rides along with the creator,
  // attached HERE rather than in each consumer.
  //
  // A public submission is stored against the publisher, so the creator alone
  // says "my colleague wrote this". The marker is the only thing that says
  // otherwise, and the requirement is that it appear wherever the creator
  // appears — list, entry, export, and the MCP read tools. Attaching it in the
  // one enrichment every one of those already goes through makes that true by
  // construction; asking each surface to remember would make it true until
  // someone adds a surface.
  //
  // Deliberately computed BEFORE the `names.size === 0` early return: a form
  // whose publisher was since deleted resolves no names, and the marker must
  // survive that — otherwise the entry silently loses the only thing marking it
  // as a stranger's.
  const marked = items.map((item) =>
    item.sourceType === "form_view"
      ? {
          ...item,
          values: {
            ...item.values,
            __publicSubmission: { formName: item.sourceEntityName ?? null },
          },
        }
      : item,
  );
  if (names.size === 0) return marked;
  return marked.map((item) => {
    const assigneeId = assigneeFieldId
      ? readAssignedUserId(item.values, assigneeFieldId)
      : null;
    const assignee = assigneeId ? names.get(assigneeId) : undefined;
    const creator = item.createdById ? names.get(item.createdById) : undefined;

    // A userId -> display name map covering every user field on the entry, so
    // any consumer can render a name without knowing which field is which.
    const userNames: Record<string, string> = {};
    for (const fieldId of userFieldIds) {
      const uid = readAssignedUserId(item.values, fieldId);
      const info = uid ? names.get(uid) : undefined;
      if (uid && info) userNames[uid] = info.name;
    }

    const hasNames = Object.keys(userNames).length > 0;
    if (!assignee && !creator && !hasNames) return item;
    return {
      ...item,
      values: {
        ...item.values,
        ...(assignee ? { __assigneeName: assignee.name } : {}),
        ...(creator ? { __createdByName: creator.name } : {}),
        ...(hasNames ? { __userNames: userNames } : {}),
      },
    };
  });
}

/**
 * Load community data for a set of entries in four batch queries — never
 * per-entry, since this runs on every list render.
 */
export async function loadCommunityData(
  prisma: PrismaClient,
  entryIds: string[],
  userId: string,
): Promise<Map<string, CommunityData>> {
  const out = new Map<string, CommunityData>();
  if (entryIds.length === 0) return out;

  for (const id of entryIds) {
    out.set(id, {
      voteScore: 0,
      userVote: null,
      commentCount: 0,
      reactionCounts: {},
      userReactions: [],
    });
  }

  const [votes, commentGroups, reactions] = await Promise.all([
    // One query yields both the aggregate score and this user's own vote.
    prisma.spaceVote.findMany({
      where: { entryId: { in: entryIds } },
      select: { entryId: true, direction: true, userId: true },
    }),
    prisma.spaceComment.groupBy({
      by: ["entryId"],
      where: { entryId: { in: entryIds }, deletedAt: null },
      _count: { _all: true },
    }),
    prisma.spaceReaction.findMany({
      where: { entryId: { in: entryIds } },
      select: { entryId: true, reactionType: true, userId: true },
    }),
  ]);

  for (const v of votes) {
    const row = out.get(v.entryId);
    if (!row) continue;
    row.voteScore += v.direction === "up" ? 1 : -1;
    if (v.userId === userId) row.userVote = v.direction === "up" ? "up" : "down";
  }

  for (const g of commentGroups) {
    const row = out.get(g.entryId);
    if (row) row.commentCount = g._count._all;
  }

  for (const r of reactions) {
    const row = out.get(r.entryId);
    if (!row) continue;
    row.reactionCounts[r.reactionType] = (row.reactionCounts[r.reactionType] ?? 0) + 1;
    if (r.userId === userId) row.userReactions.push(r.reactionType);
  }

  return out;
}

/**
 * Merge community data into each entry's `values` under the `__` keys the UI reads.
 * Returns new objects rather than mutating the projected records.
 */
export function attachCommunityData(
  items: ProjectedRecord[],
  data: Map<string, CommunityData>,
): EnrichedRecord[] {
  return items.map((item) => {
    const d = data.get(item.id);
    if (!d) return item;
    return {
      ...item,
      values: {
        ...item.values,
        __voteScore: d.voteScore,
        __userVote: d.userVote,
        __commentCount: d.commentCount,
        __reactionCounts: d.reactionCounts,
        __userReactions: d.userReactions,
      },
    };
  });
}

/**
 * The three community sort modes the UI offers that no field can express.
 * `newest` / `oldest` are plain `__createdAt` sorts and are handled upstream
 * by the normal SortSpec path — they never reach here.
 */
export type CommunitySort = "hot" | "most_voted" | "most_discussed";

export function isCommunitySort(value: string | undefined): value is CommunitySort {
  return value === "hot" || value === "most_voted" || value === "most_discussed";
}

/**
 * Order entries by a community metric.
 *
 * `hot` blends score with recency using the Reddit-style logarithmic decay:
 * an entry's weight is its score damped by the age of the entry in hours, so a
 * post with a few quick votes outranks an older post with slightly more.
 *
 * Ties break on newest-first so the order is deterministic — without a
 * tiebreaker, entries with equal scores would shuffle between requests.
 */
export function sortByCommunity<T extends { id: string; createdAt: string }>(
  items: T[],
  data: Map<string, CommunityData>,
  mode: CommunitySort,
  now: number,
): T[] {
  const createdAt = (item: T): number => {
    const parsed = new Date(item.createdAt).getTime();
    return Number.isNaN(parsed) ? 0 : parsed;
  };

  const weight = (item: T): number => {
    const d = data.get(item.id);
    if (!d) return 0;
    if (mode === "most_voted") return d.voteScore;
    if (mode === "most_discussed") return d.commentCount;
    // hot
    const ageHours = Math.max(0, (now - createdAt(item)) / 3_600_000);
    return d.voteScore / Math.pow(ageHours + 2, 1.5);
  };

  return [...items].sort((a, b) => {
    const diff = weight(b) - weight(a);
    if (diff !== 0) return diff;
    return createdAt(b) - createdAt(a);
  });
}
