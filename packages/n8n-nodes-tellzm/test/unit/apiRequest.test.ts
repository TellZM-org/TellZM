import { describe, expect, it, vi } from "vitest";

// The package's entry file needs an optional module that only n8n itself brings along.
vi.mock("n8n-workflow", () => ({ NodeApiError: class extends Error {}, NodeOperationError: class extends Error {} }));

import { apiRequest } from "../../nodes/Tellzm/helpers/apiRequest.js";
import { mcpCall } from "../../nodes/Tellzm/helpers/mcpCall.js";

function context(answer: unknown) {
  const requestOAuth2 = vi.fn(async () => answer);
  const ctx = {
    getCredentials: async () => ({ tellzmAddress: "https://tellzm.example.com" }),
    helpers: { requestOAuth2 },
    getNode: () => ({ name: "TellZM" }),
  };
  return { ctx: ctx as never, requestOAuth2 };
}

describe("requests with the sign-in of a credential", () => {
  it("go to that TellZM and follow no redirect", async () => {
    const rest = context({ data: [] });
    await apiRequest.call(rest.ctx, "GET", "/tasks");
    const mcp = context({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } });
    await mcpCall.call(mcp.ctx, "list_tasks");

    const noRedirect = { followRedirect: false, followAllRedirects: false };
    expect(rest.requestOAuth2).toHaveBeenCalledWith(
      "tellzmOAuth2Api",
      expect.objectContaining({ url: "https://tellzm.example.com/api/tasks", ...noRedirect }),
    );
    expect(mcp.requestOAuth2).toHaveBeenCalledWith(
      "tellzmOAuth2Api",
      expect.objectContaining({ url: "https://tellzm.example.com/api/mcp", ...noRedirect }),
    );
  });

  it("are refused for another host before anything is sent", async () => {
    const { ctx, requestOAuth2 } = context({});
    await expect(apiRequest.call(ctx, "GET", "https://evil.example/tasks")).rejects.toThrow(/not on the TellZM/);
    expect(requestOAuth2).not.toHaveBeenCalled();
  });
});
