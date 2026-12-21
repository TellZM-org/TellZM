// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const confirmLeaving = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("../../lib/unsaved-work", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/unsaved-work")>()),
  confirmDiscardingUnsavedWork: confirmLeaving,
}));

const REFUSAL = { code: "AUTH_POLICY_VIOLATION", details: { control: "mfa" } };
const assign = vi.fn();
let onPolicyViolation: typeof import("../policy-enrollment").onPolicyViolation;

function at(pathname: string, search = ""): void {
  Object.defineProperty(window, "location", { value: { pathname, search, assign }, writable: true });
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  confirmLeaving.mockReset();
  assign.mockReset();
  // What the module remembers lives as long as the page.
  vi.resetModules();
  ({ onPolicyViolation } = await import("../policy-enrollment"));
  at("/acme/tasks", "?view=board");
});

describe("onPolicyViolation", () => {
  it("leaves once for the set-up, with the way back, however many requests are refused", async () => {
    confirmLeaving.mockResolvedValue(true);
    onPolicyViolation(REFUSAL);
    onPolicyViolation(REFUSAL);
    await settled();
    onPolicyViolation(REFUSAL);
    await settled();
    expect(confirmLeaving).toHaveBeenCalledTimes(1);
    expect(assign.mock.calls).toEqual([[`/auth/enrol-two-step?redirect_url=${encodeURIComponent("/acme/tasks?view=board")}`]]);
  });

  it("asks again only at another address when the person stays", async () => {
    confirmLeaving.mockResolvedValue(false);
    onPolicyViolation(REFUSAL);
    await settled();
    onPolicyViolation(REFUSAL);
    await settled();
    expect(confirmLeaving).toHaveBeenCalledTimes(1);
    at("/acme/docs");
    onPolicyViolation(REFUSAL);
    await settled();
    expect(confirmLeaving).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it.each([
    ["the set-up page itself", "/auth/enrol-two-step", REFUSAL],
    ["another control", "/acme/tasks", { code: "AUTH_POLICY_VIOLATION", details: { control: "sso" } }],
    ["another refusal", "/acme/tasks", { code: "FORBIDDEN", details: { control: "mfa" } }],
    ["a refusal without details", "/acme/tasks", { code: "AUTH_POLICY_VIOLATION" }],
  ])("does nothing for %s", async (_name, path, refusal) => {
    at(path);
    onPolicyViolation(refusal);
    await settled();
    expect(confirmLeaving).not.toHaveBeenCalled();
  });
});
