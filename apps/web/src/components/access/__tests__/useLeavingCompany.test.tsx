// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LEAVES_WORKSPACES } from "@axon/shared-types";
import { AccessLossCancelled } from "../../../lib/access-loss";
import { ApiError } from "../../../lib/api-client";
import { useLeavingCompany } from "../useLeavingCompany";

afterEach(cleanup);

const send = vi.fn();
const done = vi.fn();
function Host() {
  const { leave, dialog } = useLeavingCompany({ title: "Remove Lena?", note: "Lena leaves these workspaces.", confirm: "Remove" });
  return (
    <>
      <button type="button" onClick={() => void leave(send).then(() => done("gone"), done)}>Start</button>
      {dialog}
    </>
  );
}

it("names the workspaces, says which one gets a new owner, and sends the confirmation", async () => {
  const details = { fingerprint: "fp", workspaces: [{ id: "w1", name: "Garden", becomesYours: true }, { id: "w2", name: "Kitchen" }] };
  send.mockImplementation(async (input: { confirmWorkspaces?: string }) => {
    if (input.confirmWorkspaces !== "fp") throw new ApiError(LEAVES_WORKSPACES, "Leaves workspaces", 409, details);
  });
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const [garden, kitchen] = await screen.findAllByRole("listitem");
  expect(garden!.textContent).toBe("GardenNobody else owns it. You become its owner.");
  expect(kitchen!.textContent).toBe("Kitchen");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(done.mock.calls[0]![0]).toBeInstanceOf(AccessLossCancelled));
  expect(send).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(done).toHaveBeenLastCalledWith("gone"));
});
