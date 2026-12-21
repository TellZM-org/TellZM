// Cursor-based pagination iterator for /list operations.
// Walks `nextCursor` until the API stops returning one, yielding each page's
// items. Returns the full array — n8n's per-item memory is the user's
// constraint, not ours.

import type { IExecuteFunctions } from "n8n-workflow";
import { apiRequest } from "./apiRequest.js";

type PageEnvelope<T> = {
  items: T[];
  nextCursor?: string | null;
};

const MAX_PAGES = 500; // safety cap so a buggy server can't loop us forever

export async function paginate<T = Record<string, unknown>>(
  ctx: IExecuteFunctions,
  path: string,
  baseQs: Record<string, unknown> = {},
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const qs: Record<string, unknown> = { ...baseQs };
    if (cursor) qs.cursor = cursor;
    const res = (await apiRequest.call(ctx, "GET", path, { qs })) as unknown as PageEnvelope<T> | { data: PageEnvelope<T> };
    const envelope = "data" in res ? res.data : (res as PageEnvelope<T>);
    all.push(...envelope.items);
    cursor = envelope.nextCursor;
    if (!cursor) return all;
  }
  // Hit the cap — return what we have and let the workflow see a warning.
  return all;
}
