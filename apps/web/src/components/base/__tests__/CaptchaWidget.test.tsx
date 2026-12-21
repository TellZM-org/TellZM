/**
 * Feature 072 — CaptchaWidget mounts for visible providers.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { CaptchaWidget } from "../CaptchaWidget";

afterEach(() => {
  cleanup();
  document.querySelectorAll("script").forEach((s) => s.remove());
});

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("CaptchaWidget", () => {
  it("renders a container for turnstile without throwing", () => {
    vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      const script = node as HTMLScriptElement;
      if (script.tagName === "SCRIPT") {
        queueMicrotask(() => script.onload?.(new Event("load")));
      }
      return node;
    });

    Object.defineProperty(window, "turnstile", {
      configurable: true,
      value: {
        render: vi.fn(() => "widget-1"),
        reset: vi.fn(),
      },
    });

    const onTokenChange = vi.fn();
    const { container } = render(
      <CaptchaWidget
        config={{ provider: "turnstile", siteKey: "test-site-key" }}
        onTokenChange={onTokenChange}
      />,
    );

    expect(container.querySelector(".min-h-\\[65px\\]")).toBeTruthy();
  });
});
