import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mutate = vi.hoisted(() => vi.fn());
vi.mock("../../../../hooks/useWorkflowApprovals", () => ({ useConfirmAddress: () => ({ mutate, isPending: false }) }));

import { WaitingAddresses } from "../WaitingAddresses";

afterEach(cleanup);

describe("a new address that waits", () => {
  it("whoever may confirm it sees the address, and confirms exactly that one", () => {
    render(<WaitingAddresses workflowId="w1" addresses={[{ endpointId: "e1", name: "Orders", url: "https://example.com/new" }]} />);
    expect(screen.getByText("https://example.com/new")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm this address" }));
    expect(mutate).toHaveBeenCalledWith({ endpointId: "e1", url: "https://example.com/new" });
  });

  it("other people see that it waits, without the address and without the button", () => {
    render(<WaitingAddresses workflowId="w1" addresses={[{ endpointId: "e1", name: "Orders", url: null }]} />);
    expect(screen.getByText(/sends nothing there until its\s+owner or an admin confirms it/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
