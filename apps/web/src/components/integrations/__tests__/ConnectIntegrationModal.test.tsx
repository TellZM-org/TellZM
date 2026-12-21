import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { api } = vi.hoisted(() => ({ api: { post: vi.fn(), delete: vi.fn() } }));
vi.mock("../../../lib/api-client", () => ({ api }));

import { ConnectIntegrationModal } from "../ConnectIntegrationModal";

function connectSlack() {
  const [onOpenChange, onCreated] = [vi.fn(), vi.fn()];
  render(<ConnectIntegrationModal open onOpenChange={onOpenChange} workspaceId="w1" onCreated={onCreated} />);
  fireEvent.click(screen.getByText("Slack"));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  return { onOpenChange, onCreated };
}

const answer = (test: { connected: boolean; message: string }) =>
  api.post.mockImplementation(async (url: string) => (url === "/integrations/i1/test" ? test : { id: "i1" }));

describe("connecting an integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.delete.mockResolvedValue({});
  });
  afterEach(cleanup);

  it("asks the other side before it says that it works", async () => {
    answer({ connected: true, message: "" });
    const { onOpenChange, onCreated } = connectSlack();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("says why it does not work and keeps nothing", async () => {
    answer({ connected: false, message: "Connection failed: invalid_auth" });
    const { onOpenChange, onCreated } = connectSlack();
    expect(await screen.findByText("Connection failed: invalid_auth")).toBeInTheDocument();
    expect(api.delete.mock.calls).toEqual([["/integrations/i1"]]);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });
});
