import type { Prisma } from "@prisma/client";

/**
 * The order of a page's blocks wherever they are read (spec 079, R-D18):
 * `position`, then `createdAt`, then `id`. The live document is built in this
 * order and the index writers resolve an index in it, so a block read at index
 * i is the block an index write at i changes, also when positions tie.
 */
export const BLOCK_LOAD_ORDER = [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] satisfies Prisma.PageBlockOrderByWithRelationInput[];
