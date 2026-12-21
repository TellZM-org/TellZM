// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDebouncedRemoteField } from "../useDebouncedRemoteField";

describe("useDebouncedRemoteField", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not overwrite local text when remote value changes during focus", () => {
    const onPersist = vi.fn();
    const { result, rerender } = renderHook(
      ({ remoteValue }) =>
        useDebouncedRemoteField({ remoteValue, onPersist, delayMs: 400 }),
      { initialProps: { remoteValue: "Hello" } },
    );

    act(() => {
      result.current.inputProps.onFocus();
      result.current.inputProps.onChange({
        target: { value: "Hello world" },
      } as React.ChangeEvent<HTMLInputElement>);
    });

    rerender({ remoteValue: "Hel" });
    expect(result.current.value).toBe("Hello world");
  });

  it("persists after debounce and on blur", () => {
    const onPersist = vi.fn();
    const { result } = renderHook(() =>
      useDebouncedRemoteField({ remoteValue: "", onPersist, delayMs: 400 }),
    );

    act(() => {
      result.current.inputProps.onChange({
        target: { value: "Saved text" },
      } as React.ChangeEvent<HTMLInputElement>);
    });

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(onPersist).toHaveBeenCalledWith("Saved text");

    onPersist.mockClear();
    act(() => {
      result.current.inputProps.onChange({
        target: { value: "On blur" },
      } as React.ChangeEvent<HTMLInputElement>);
      result.current.inputProps.onBlur();
    });
    expect(onPersist).toHaveBeenCalledWith("On blur");
  });

  it("keeps local text and surfaces an error when persist fails", async () => {
    const onPersist = vi.fn(() => Promise.reject(new Error("Network error")));
    const { result } = renderHook(() =>
      useDebouncedRemoteField({ remoteValue: "Hi", onPersist, delayMs: 600 }),
    );

    act(() => {
      result.current.inputProps.onChange({
        target: { value: "Hello" },
      } as React.ChangeEvent<HTMLInputElement>);
    });

    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });

    expect(result.current.value).toBe("Hello");
    expect(result.current.saveError).toMatch(/network error/i);
  });

  it("saves what is still waiting when the page closes, and nothing when nothing was typed", () => {
    const onPersist = vi.fn();
    const { result, unmount } = renderHook(() => useDebouncedRemoteField({ remoteValue: "Old", onPersist }));
    act(() => {
      result.current.inputProps.onFocus();
      result.current.inputProps.onBlur();
    });
    expect(onPersist).not.toHaveBeenCalled();
    act(() => result.current.inputProps.onChange({ target: { value: "New" } } as React.ChangeEvent<HTMLInputElement>));
    unmount();
    expect(onPersist.mock.calls).toEqual([["New"]]);
  });
});
