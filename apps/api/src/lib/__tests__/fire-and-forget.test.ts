/**
 * Tests for lib/fire-and-forget.ts (spec 078 T103, research R18).
 *
 * fireAndForget(promise, label) must catch a rejection at the call site and
 * report it — console always (visible in dev/logs) and through the error
 * reporter (lib/instrument.ts, mocked here so the call shape is asserted
 * without a DSN — the reporter must stay off in tests). A resolving
 * promise reports nothing. fireAndForget itself never throws and never
 * returns a promise the caller has to handle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Mock } from "vitest";

vi.mock("../instrument.js", () => ({
  reportError: vi.fn(),
}));

import { fireAndForget } from "../fire-and-forget.js";
import { reportError } from "../instrument.js";

const reportErrorMock = reportError as unknown as Mock;

/** Drain the microtask queue so the .catch handler has run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("fireAndForget", () => {
  let consoleSpy: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it("catches a rejection and reports it with the label, without throwing", async () => {
    const boom = new Error("detached work failed");
    expect(() =>
      fireAndForget(Promise.reject(boom), "test:detached-op"),
    ).not.toThrow();
    await flush();
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
    expect(reportErrorMock).toHaveBeenCalledWith(boom, {
      tags: { kind: "fire_and_forget", label: "test:detached-op" },
    });
    expect(consoleSpy).toHaveBeenCalledTimes(1);
    expect(String(consoleSpy.mock.calls[0]?.[0])).toContain("test:detached-op");
    expect(consoleSpy.mock.calls[0]?.[1]).toBe(boom);
  });

  it("reports a late rejection (after the calling turn ended)", async () => {
    let rejectLater: (err: unknown) => void = () => {};
    const late = new Promise((_resolve, reject) => {
      rejectLater = reject;
    });
    fireAndForget(late, "test:late-rejection");
    rejectLater(new Error("rejected after the fact"));
    await flush();
    expect(reportErrorMock).toHaveBeenCalledTimes(1);
  });

  it("reports nothing when the promise resolves", async () => {
    fireAndForget(Promise.resolve("ok"), "test:resolving-op");
    await flush();
    expect(reportErrorMock).not.toHaveBeenCalled();
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it("reports non-Error rejection reasons untouched", async () => {
    fireAndForget(Promise.reject("a string reason"), "test:non-error");
    await flush();
    expect(reportErrorMock).toHaveBeenCalledWith("a string reason", {
      tags: { kind: "fire_and_forget", label: "test:non-error" },
    });
  });

  it("does not let a reporter failure escape (reporter throwing is swallowed)", async () => {
    reportErrorMock.mockImplementation(() => {
      throw new Error("reporter exploded");
    });
    expect(() =>
      fireAndForget(Promise.reject(new Error("src")), "test:reporter-throws"),
    ).not.toThrow();
    await flush();
    // the catch inside fireAndForget already ran; nothing else to assert —
    // the point is that this test file reports no unhandled rejection.
    expect(consoleSpy).toHaveBeenCalledTimes(1);
  });
});
