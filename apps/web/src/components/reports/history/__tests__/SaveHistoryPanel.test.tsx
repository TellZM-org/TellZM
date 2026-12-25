import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { api } from "../../../../lib/api-client";
import { SaveHistoryPanel } from "../SaveHistoryPanel";
import { OFF, ON, serve, show } from "./harness";

vi.mock("../../../../lib/api-client", async (original) => ({
  ...(await original<typeof import("../../../../lib/api-client")>()),
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

const open = (schedule: unknown, mayManage = true) => {
  serve({ "/reports/r1/schedule": schedule, "/users/me": { id: "me", email: "a@example.test", name: "Alex", timezone: "Asia/Tokyo" } });
  return show(<SaveHistoryPanel reportId="r1" mayManage={mayManage} onClose={() => {}} />);
};
const button = (name: string) => screen.findByRole("button", { name });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("SaveHistoryPanel", () => {
  it("starts saving with the zone of the person and says whose access is used and who sees what", async () => {
    vi.mocked(api.put).mockResolvedValue(ON);
    open(OFF);
    expect(await screen.findByText(/Your access is used to calculate/)).toBeInTheDocument();
    expect(screen.getByText(/stays hidden from that person\. Saved figures are kept for 2 years/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Every Monday" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Time zone" })).toHaveValue("Asia/Tokyo"));
    fireEvent.click(await button("Start saving"));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/reports/r1/schedule", { frequency: "weekly", timeZone: "Asia/Tokyo" }));
  });

  it("shows the refusal of the plan and stays off", async () => {
    vi.mocked(api.put).mockRejectedValue(new Error("Your plan does not include this."));
    open(OFF);
    fireEvent.click(await button("Start saving"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your plan does not include this.");
    expect(screen.getByText("Saving is off.")).toBeInTheDocument();
  });

  it("shows a change at once and takes it back when it fails", async () => {
    let fail: (err: Error) => void = () => {};
    vi.mocked(api.put).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    open(ON);
    expect(await screen.findByText("Every day, UTC")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Every Monday" }));
    fireEvent.click(await button("Save changes"));
    expect(await screen.findByText("Every Monday, UTC")).toBeInTheDocument();
    fail(new Error("No connection"));
    expect(await screen.findByText("Every day, UTC")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("No connection");
  });

  it("turns saving off and saves once by hand", async () => {
    vi.mocked(api.delete).mockResolvedValue(OFF);
    vi.mocked(api.post).mockResolvedValue({ day: "2026-05-04" });
    open(ON);
    fireEvent.click(await button("Save once now"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/reports/r1/snapshots", { timeZone: "UTC" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Turn off" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/reports/r1/schedule"));
  });

  it.each([
    ["person_left", /no longer in this workspace/, true],
    ["no_right", /may no longer manage this report/, true],
    ["plan", /The plan does not include saving|plan does not include saving/, false],
  ] as const)("a pause (%s) gives its reason and, where a person can help, the way on", async (pausedReason, text, canContinue) => {
    open({ ...ON, state: "paused", pausedReason, nextAt: null });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue with my access" }) !== null).toBe(canContinue);
  });

  it("a person who may only view sees the state and no control", async () => {
    open({ ...ON, missedInRow: 3 }, false);
    expect(await screen.findByText("Alex")).toBeInTheDocument();
    expect(screen.getByText("The last 3 planned days were not saved.")).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Close"]);
  });

  it("offers to try again when the state cannot be loaded", async () => {
    open(new Error("down"));
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
