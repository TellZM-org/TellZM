// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { copyToClipboard } from "../copy-to-clipboard";

describe("copyToClipboard", () => {
  it("returns Copied when clipboard.writeText succeeds", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const result = await copyToClipboard(() => "hello");
    expect(result).toEqual({ ok: true, message: "Copied" });
  });

  it("falls back to manual copy when clipboard is missing", async () => {
    Object.assign(navigator, { clipboard: undefined });
    const select = vi.fn();
    const result = await copyToClipboard(() => "hello", select);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Ctrl\+C/);
    expect(select).toHaveBeenCalled();
  });
});
