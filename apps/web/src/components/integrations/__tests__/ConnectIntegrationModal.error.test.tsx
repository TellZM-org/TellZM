import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../../../lib/api-client";

const { api } = vi.hoisted(() => ({ api: { post: vi.fn(), delete: vi.fn() } }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api };
});

import { ConnectIntegrationModal } from "../ConnectIntegrationModal";

describe("ConnectIntegrationModal API errors", () => {
  afterEach(cleanup);

  it("shows the server message when create fails with ApiError", async () => {
    api.post.mockRejectedValue(
      new ApiError("VALIDATION_ERROR", "That address is not allowed.", 400),
    );
    render(
      <ConnectIntegrationModal open onOpenChange={() => {}} workspaceId="w1" onCreated={() => {}} />,
    );
    fireEvent.click(screen.getByText("REST API"));
    fireEvent.change(screen.getByPlaceholderText("https://api.example.com"), {
      target: { value: "http://10.0.0.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("That address is not allowed.")).toBeInTheDocument();
    await waitFor(() => expect(api.post).toHaveBeenCalled());
  });
});
