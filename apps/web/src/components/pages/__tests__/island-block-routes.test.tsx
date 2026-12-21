/**
 * A block's own settings cannot choose the API route a click or a render
 * calls: the button and the embed use the page the block is shown on, and a
 * stored `props.pageId` (nothing writes one; an old or pasted block may carry
 * one) is ignored. The real API client runs; only `fetch` is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { API_URL } from "../../../lib/api-client";
import { ButtonBlock } from "../blocks/ButtonBlock";
import { EmbedBlock } from "../blocks/EmbedBlock";

const HOSTILE_PAGE_ID = "../invites/T/accept?x=";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function requestedUrls(): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]));
}

describe("island blocks call their own page's routes", () => {
  it("a button click posts to this page's execute route, whatever props.pageId says", async () => {
    const block = { id: "blk-1", type: "button", content: null, props: { label: "Go", pageId: HOSTILE_PAGE_ID, actions: [] }, direction: "auto", pageId: "page-1" };
    const { getByRole } = render(wrap(<ButtonBlock block={block} onUpdate={() => {}} />));
    fireEvent.click(getByRole("button", { name: "Go" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requestedUrls()).toEqual([`${API_URL}/pages/page-1/blocks/blk-1/execute`]);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("a button shown without a page calls nothing", async () => {
    const block = { id: "blk-1", type: "button", content: null, props: { label: "Go", pageId: HOSTILE_PAGE_ID, actions: [] }, direction: "auto" };
    const { getByRole } = render(wrap(<ButtonBlock block={block} onUpdate={() => {}} />));
    fireEvent.click(getByRole("button", { name: "Go" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an embed reads this page's embed route on render, whatever props.pageId says", async () => {
    const block = {
      id: "blk-2",
      type: "embed",
      content: null,
      props: { sourceType: "base_table", sourceId: "t1", pageId: HOSTILE_PAGE_ID },
      direction: "auto",
      pageId: "page-1",
    };
    render(wrap(<EmbedBlock block={block} readOnly onUpdate={() => {}} />));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requestedUrls()).toEqual([`${API_URL}/pages/page-1/embeds/blk-2/data`]);
  });

  it("an embed shown without a page calls nothing", async () => {
    const block = { id: "blk-2", type: "embed", content: null, props: { sourceType: "base_table", sourceId: "t1", pageId: HOSTILE_PAGE_ID }, direction: "auto" };
    render(wrap(<EmbedBlock block={block} readOnly onUpdate={() => {}} />));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a block id that is not a plain id is sent as one encoded segment", async () => {
    const block = { id: "a/../../invites/T", type: "button", content: null, props: { label: "Go", actions: [] }, direction: "auto", pageId: "page-1" };
    const { getByRole } = render(wrap(<ButtonBlock block={block} onUpdate={() => {}} />));
    fireEvent.click(getByRole("button", { name: "Go" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(requestedUrls()).toEqual([`${API_URL}/pages/page-1/blocks/a%2F..%2F..%2Finvites%2FT/execute`]);
  });
});
