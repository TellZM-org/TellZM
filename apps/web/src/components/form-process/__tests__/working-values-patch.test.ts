import { describe, expect, it } from "vitest";
import { patchForDirtyStages } from "../instance/working-values-patch";

describe("patchForDirtyStages", () => {
  it("includes only dirty stage refs", () => {
    const values = {
      a: { x: 1 },
      b: { y: 2 },
      c: { z: 3 },
    };
    expect(patchForDirtyStages(values, new Set(["b"]))).toEqual({ b: { y: 2 } });
  });
});
