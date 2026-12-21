import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { api, calls } = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown?]>,
  api: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock("../../lib/api-client", () => ({ api }));
vi.mock("../../lib/socket", () => ({ getSocket: () => null }));

import { useTriggerDraft } from "../useTriggerDraft";

let stored: Record<string, unknown>;
let finishSave: (() => void) | null;

async function openDraft() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  const view = renderHook(() => useTriggerDraft("d1"), { wrapper });
  await waitFor(() => expect(view.result.current.localValues).toEqual({ s1: { title: "Old" } }));
  return view;
}

describe("a draft of a process", () => {
  beforeEach(() => {
    calls.length = 0;
    stored = { title: "Old" };
    finishSave = null;
    let version = 0;
    vi.clearAllMocks();
    api.get.mockImplementation(async () => ({ id: "d1", updatedAt: `v${version}`, values: { s1: { ...stored } } }));
    api.patch.mockImplementation(async (_url: string, body: { fields: Array<{ fieldKey: string; value: unknown }> }) => {
      calls.push(["save", Object.fromEntries(body.fields.map((f) => [f.fieldKey, f.value]))]);
      await new Promise<void>((resolve) => { finishSave = resolve; });
      for (const f of body.fields) stored[f.fieldKey] = f.value;
      version += 1;
      return {};
    });
    api.post.mockImplementation(async () => { calls.push(["submit"]); return { instanceId: "i1" }; });
    api.delete.mockImplementation(async () => { calls.push(["discard"]); return { discarded: true }; });
  });

  it("is saved before it is submitted, and submitted once", async () => {
    const { result, unmount } = await openDraft();
    act(() => result.current.setFieldValue("s1", "title", "New"));
    let submitted!: Promise<unknown>;
    act(() => { submitted = Promise.all([result.current.submitWithFlush(), result.current.submitWithFlush()]); });
    await waitFor(() => expect(finishSave).not.toBeNull());
    await act(async () => { finishSave!(); await submitted; });
    expect(calls).toEqual([["save", { title: "New" }], ["submit"]]);
    unmount();
    expect(calls).toHaveLength(2);
  });

  it("keeps what is typed while a save is on its way", async () => {
    const { result } = await openDraft();
    act(() => result.current.setFieldValue("s1", "title", "One"));
    let saved!: Promise<void>;
    act(() => { saved = result.current.manualSave(); });
    await waitFor(() => expect(finishSave).not.toBeNull());
    act(() => result.current.setFieldValue("s1", "title", "One and more"));
    await act(async () => { finishSave!(); await saved; });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(result.current.localValues).toEqual({ s1: { title: "One and more" } });
    expect(result.current.dirtyCount).toBe(1);
  });

  it("is saved when the page is left, and not when it was discarded", async () => {
    const left = await openDraft();
    act(() => left.result.current.setFieldValue("s1", "title", "New"));
    left.unmount();
    await waitFor(() => expect(calls).toEqual([["save", { title: "New" }]]));

    calls.length = 0;
    const discarded = await openDraft();
    act(() => discarded.result.current.setFieldValue("s1", "title", "New"));
    await act(() => discarded.result.current.discard());
    discarded.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual([["discard"]]);
  });
});
