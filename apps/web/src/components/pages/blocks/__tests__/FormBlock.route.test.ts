import { describe, expect, it } from "vitest";
import { parseRoute } from "../../../../lib/route-segments";

describe("FormPicker workspace slug", () => {
  it("uses parseRoute so company-prefixed URLs resolve the workspace slug", () => {
    expect(parseRoute("/acme/marketing/pages/p1").workspaceSlug).toBe("marketing");
    expect(parseRoute("/marketing/pages/p1").workspaceSlug).toBe("marketing");
  });
});