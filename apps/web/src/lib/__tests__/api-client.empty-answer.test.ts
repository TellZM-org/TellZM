import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api-client";

afterEach(() => void vi.unstubAllGlobals());

it("a delete that is answered without any content has worked", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
  await expect(api.delete("/workspaces/w/members/m")).resolves.toBeUndefined();
});
