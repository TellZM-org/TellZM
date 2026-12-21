import { describe, expect, it } from "vitest";
import { apiPath, pathSegment } from "../api-path";

describe("apiPath", () => {
  it("makes every interpolated value one encoded segment", () => {
    expect(apiPath`/pages/${"../invites/T/accept?x="}/blocks/${"b 1#f"}/execute`).toBe(
      "/pages/..%2Finvites%2FT%2Faccept%3Fx%3D/blocks/b%201%23f/execute",
    );
  });

  it("leaves ordinary ids unchanged", () => {
    expect(apiPath`/pages/${"cm1abc"}/blocks/${"b_0123456789abcdef01234567"}/execute`).toBe(
      "/pages/cm1abc/blocks/b_0123456789abcdef01234567/execute",
    );
    expect(apiPath`/routines/${"r-1"}/runs/${42}`).toBe("/routines/r-1/runs/42");
  });

  it("encodes a backslash, so it is not read as a separator", () => {
    expect(pathSegment("..\\x")).toBe("..%5Cx");
  });
});
