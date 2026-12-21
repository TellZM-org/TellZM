// Pagination behaviour test. The paginate helper depends on n8n's IExecuteFunctions
// surface via apiRequest, so we stub apiRequest by replacing the module export
// for this run. Vitest's vi.mock handles that.

import { describe, expect, it, vi } from "vitest";

vi.mock("../../nodes/Tellzm/helpers/apiRequest.js", () => {
  let callCount = 0;
  const sequence: unknown[] = [];
  return {
    apiRequest: vi.fn(async function (this: unknown, _method: string, _path: string, _opts: unknown) {
      const next = sequence[callCount++];
      if (next === undefined) throw new Error(`apiRequest called too many times (call #${callCount})`);
      return next;
    }),
    __setSequence: (s: unknown[]) => {
      sequence.length = 0;
      sequence.push(...s);
      callCount = 0;
    },
    __getCallCount: () => callCount,
  };
});

import { paginate } from "../../nodes/Tellzm/helpers/paginate.js";
import * as apiRequestModule from "../../nodes/Tellzm/helpers/apiRequest.js";

type ApiRequestTestMock = typeof apiRequestModule & {
  __setSequence: (s: unknown[]) => void;
};

const mockCtx = {} as never;

describe("paginate", () => {
  it("returns all items across multiple pages", async () => {
    (apiRequestModule as ApiRequestTestMock).__setSequence([
      { items: [{ id: 1 }, { id: 2 }], nextCursor: "abc" },
      { items: [{ id: 3 }], nextCursor: null },
    ]);
    const result = await paginate(mockCtx, "/tasks");
    expect(result).toHaveLength(3);
    expect(result[0]).toEqual({ id: 1 });
    expect(result[2]).toEqual({ id: 3 });
  });

  it("handles empty result set", async () => {
    (apiRequestModule as ApiRequestTestMock).__setSequence([
      { items: [], nextCursor: null },
    ]);
    const result = await paginate(mockCtx, "/tasks");
    expect(result).toEqual([]);
  });

  it("handles single page (no nextCursor)", async () => {
    (apiRequestModule as ApiRequestTestMock).__setSequence([
      { items: [{ id: 1 }, { id: 2 }] },
    ]);
    const result = await paginate(mockCtx, "/tasks");
    expect(result).toHaveLength(2);
  });

  it("unwraps the data envelope when present", async () => {
    (apiRequestModule as ApiRequestTestMock).__setSequence([
      { data: { items: [{ id: 1 }], nextCursor: null } },
    ]);
    const result = await paginate(mockCtx, "/tasks");
    expect(result).toEqual([{ id: 1 }]);
  });
});
