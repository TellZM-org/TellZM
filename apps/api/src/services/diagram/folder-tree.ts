// 063 — descendant resolution for the two library folder trees.
import type { Prisma } from "@prisma/client";

/**
 * Which library hierarchy we are walking.
 *
 * `WhiteboardFolder` and `DiagramFolder` are separate tables with identical
 * shape, and `Whiteboard` points at them through two different columns. One
 * parameterised implementation rather than two copies: half this feature is
 * diagram folders, and a copy-pasted second version is how that half rots
 * while the first keeps working.
 */
export type FolderTree = "whiteboard" | "diagram";

type TreeConfig = {
  folderTable: string;
  /** The column on `Whiteboard` pointing into this tree. */
  boardParentColumn: string;
};

const TREES: Record<FolderTree, TreeConfig> = {
  whiteboard: { folderTable: "WhiteboardFolder", boardParentColumn: "parentWhiteboardFolderId" },
  diagram: { folderTable: "DiagramFolder", boardParentColumn: "parentDiagramFolderId" },
};

export type Descendants = {
  /** Owned by the source owner — these move. */
  owned: { folderIds: string[]; whiteboardIds: string[] };
  /** Owned by anyone else — these stay, and are counted. */
  others: { folderIds: string[]; whiteboardIds: string[] };
};

/**
 * Every folder and board beneath `rootFolderId`, split by whether the source
 * owner owns it.
 *
 * The split is not a convenience: `others` is the data FR-006's left-behind
 * count is built from. Returning only `owned` would make that count
 * unknowable, and a folder transfer that cannot say what it left behind is
 * exactly the silent-partial-handover the requirement exists to prevent.
 *
 * `sourceOwnerId` is the owner of the folder being transferred — NOT the user
 * performing the transfer. Those are different people whenever an
 * administrator moves someone else's content, and filtering by the performer
 * would move nothing at all while reporting success.
 *
 * Resolved with a recursive CTE so depth is unbounded and the whole tree costs
 * one round trip inside the caller's transaction snapshot.
 */
export async function collectDescendants(
  tx: Prisma.TransactionClient,
  tree: FolderTree,
  rootFolderId: string,
  sourceOwnerId: string,
): Promise<Descendants> {
  const cfg = TREES[tree];

  // Table and column names come from the TREES constant above — never from
  // caller input — so interpolating them here cannot be influenced externally.
  // The two values that DO come from callers are bound as parameters.
  const folderRows = await tx.$queryRawUnsafe<Array<{ id: string; ownerId: string }>>(
    `
    WITH RECURSIVE tree AS (
      SELECT "id", "ownerId" FROM "${cfg.folderTable}"
      WHERE "parentId" = $1 AND "deletedAt" IS NULL
      UNION ALL
      SELECT f."id", f."ownerId" FROM "${cfg.folderTable}" f
      INNER JOIN tree t ON f."parentId" = t."id"
      WHERE f."deletedAt" IS NULL
    )
    SELECT "id", "ownerId" FROM tree
    `,
    rootFolderId,
  );

  // Boards live under the root itself as well as under every descendant folder. A board on a page belongs to that page:
  // one that was put there before spec 086 still names the folder it came from.
  const folderScope = [rootFolderId, ...folderRows.map((f) => f.id)];
  const boardRows = await tx.$queryRawUnsafe<Array<{ id: string; ownerId: string }>>(
    `
    SELECT "id", "ownerId" FROM "Whiteboard"
    WHERE "${cfg.boardParentColumn}" = ANY($1::text[]) AND "homePageId" IS NULL AND "deletedAt" IS NULL
    `,
    folderScope,
  );

  const owned: Descendants["owned"] = { folderIds: [], whiteboardIds: [] };
  const others: Descendants["others"] = { folderIds: [], whiteboardIds: [] };

  for (const f of folderRows) {
    (f.ownerId === sourceOwnerId ? owned : others).folderIds.push(f.id);
  }
  for (const b of boardRows) {
    (b.ownerId === sourceOwnerId ? owned : others).whiteboardIds.push(b.id);
  }

  return { owned, others };
}

/** Total items in a split — the number a transfer reports as moved or left. */
export function countOf(side: { folderIds: string[]; whiteboardIds: string[] }): number {
  return side.folderIds.length + side.whiteboardIds.length;
}
