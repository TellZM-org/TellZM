/**
 * Phase 6 fix round 1 — typed text is stored, or still on the screen with a
 * status that says it is not, and leaving always asks first. The edges of the
 * save: a lost answer (C2), access that changes after the page opened (C1),
 * leaving and coming back (C3), newer content from the server (I1), a request
 * that never answers (I4) and a whiteboard created by the server (I5).
 *
 * Started from the reviewer's probes (`p6rev/save.probe.test.tsx`). The real
 * API client runs over a stubbed `fetch`; the page route is either the
 * harness's `renderEditor` (the route's answers passed in by hand) or
 * `RouteLike` (the route's cached query).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { PageBlockDTO, PageDTO, SaveDocumentInput } from "@axon/shared-types";
import { setSessionOwner } from "../../../../lib/session-owner";
import { createSaver, trackedSaverCount, attachSaver } from "../saverRegistry";
import { confirmDiscardingUnsavedWork } from "../../../../lib/unsaved-work";
import { setTokenGetter } from "../../../../lib/api-client";
import { blocksToDoc } from "@axon/page-doc";
import { PageDocEditor } from "../PageDocEditor";
import {
  RouteLike,
  cursorAtEndOf,
  editorElement,
  editorIn,
  jsonResponse,
  pageDTO,
  pressKey,
  refusal,
  renderEditor,
  row,
  stubFetch,
  testClient,
  typeText,
  questionDialog,
  answerWith,
} from "./editorHarness";

vi.mock("../../../../lib/socket", () => ({ getSocket: () => null }));
const reloadPage = vi.fn();
vi.mock("../../../../lib/navigate", () => ({ reloadPage: () => reloadPage(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

vi.setConfig({ testTimeout: 20_000 });

let net: ReturnType<typeof stubFetch>;
let owner = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  net = stubFetch();
  reloadPage.mockReset();
  setSessionOwner(`user-${owner}`);
});

afterEach(async () => {
  cleanup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  // A new person: every saver of this test is dropped, so nothing reaches the next test.
  owner += 1;
  setSessionOwner(`user-${owner}`);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Waits until `check` holds, letting real I/O run (a `Response` body is read asynchronously). */
async function until(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!check() && performance.now() < deadline) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(check()).toBe(true);
}

function body(index: number): SaveDocumentInput {
  const put = net.puts()[index];
  if (put === undefined) throw new Error(`no PUT #${index}`);
  return put.body as SaveDocumentInput;
}

function lastBody(): SaveDocumentInput {
  return body(net.puts().length - 1);
}

function textOf(input: SaveDocumentInput, id: string): string {
  const block = input.blocks.find((b) => b.id === id);
  if (block === undefined || "opaque" in block) return "";
  return JSON.stringify(block.content);
}

function status(): string {
  return screen.getByTestId("header").querySelector("[data-save-state]")?.textContent ?? "";
}

function beforeUnloadAsks(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const blocks = () => [row("p1", "paragraph", { text: "Hello" }, 0), row("p2", "paragraph", { text: "World" }, 1)];

async function open(page?: Partial<PageDTO>, rows = blocks()) {
  const rendered = renderEditor(rows, { page });
  await until(() => editorElement(rendered.container) !== null);
  return { ...rendered, editor: editorIn(rendered.container) };
}

function stored(version: number, p1 = "Hello", p2 = "World", extra: Partial<PageDTO> = {}): PageDTO {
  return pageDTO([row("p1", "paragraph", { text: p1 }, 0), row("p2", "paragraph", { text: p2 }, 1)], { contentVersion: version, ...extra });
}

function mountRoute(qc: QueryClient, pageId = "page-1") {
  return render(
    <QueryClientProvider client={qc}>
      <RouteLike pageId={pageId} />
    </QueryClientProvider>,
  );
}

describe("C2 — a save stored whose answer was lost", () => {
  it("reads the page on the conflict, finds its own save, takes that version and sends the later typing", async () => {
    // 1st PUT: the server stores it (version 8) but the answer is lost.
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "A");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    net.serve(stored(8, "HelloA"));
    typeText(editor, "BCD");
    await advance(1_000); // the backoff retry, with base 7: the server says the page moved
    expect(net.puts().length).toBeGreaterThanOrEqual(2);
    expect(body(1).baseVersion).toBe(7);
    await until(() => net.puts().length === 3);
    expect(body(2).baseVersion).toBe(8);
    expect(textOf(body(2), "p1")).toContain("HelloABCD");
    expect(screen.queryByText("This page changed elsewhere. Reload to continue.")).toBeNull();
    expect(editor.isEditable).toBe(true);
    await advance();
    expect(status()).toBe("Saved");
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("a 5xx is an unknown outcome too", async () => {
    net.reply(refusal(502, "BAD_GATEWAY"), refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "A");
    await advance(2_000);
    net.serve(stored(8, "HelloA"));
    await advance(1_000);
    expect(net.puts()).toHaveLength(2);
    await until(() => net.pageReads().length >= 2);
    await advance();
    expect(screen.queryByText("This page changed elsewhere. Reload to continue.")).toBeNull();
    expect(status()).toBe("Saved");
  });

  it("a page that holds something else is a real conflict: the text stays, leaving asks, Reload asks first", async () => {
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor, container } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "A");
    await advance(2_000);
    net.serve(stored(9, "Hello", "Changed by someone else"));
    typeText(editor, "BCD");
    await advance(1_000);
    await until(() => screen.queryByText("This page changed elsewhere. Reload to continue.") !== null);
    expect(net.puts()).toHaveLength(2);
    expect(editor.isEditable).toBe(false);
    expect(container.textContent).toContain("HelloABCD");
    expect(status()).toBe("Read-only");
    expect(beforeUnloadAsks()).toBe(true);

    // T102: the app's question dialog, not the browser's.
    const confirm = vi.spyOn(window, "confirm");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await advance();
    expect(questionDialog()).not.toBeNull();
    answerWith("Keep my text");
    await advance();
    expect(questionDialog()).toBeNull();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(beforeUnloadAsks()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await advance();
    answerWith("Reload");
    await advance();
    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    // The person chose to lose it: the tab no longer asks.
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("a conflict with no answer lost stops at once, without reading the page", async () => {
    net.reply(refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    const reads = net.pageReads().length;
    cursorAtEndOf(editor, "p1");
    typeText(editor, "A");
    await advance(2_000);
    await advance();
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeTruthy();
    expect(net.pageReads()).toHaveLength(reads);
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("a failed read is a network failure: Offline, and the save is tried again later", async () => {
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"), refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "A");
    await advance(2_000);
    net.replyTo("GET", "network");
    await advance(1_000);
    await until(() => status() === "Offline");
    expect(screen.queryByText("This page changed elsewhere. Reload to continue.")).toBeNull();
    net.serve(stored(8, "HelloA"));
    await advance(2_000);
    await until(() => status() === "Saved");
    expect(screen.queryByText("This page changed elsewhere. Reload to continue.")).toBeNull();
  });
});

describe("C1 — access that changes after the page opened", () => {
  it("edit access granted later builds the editor again from that answer; a move saves its content under its version", async () => {
    const { container, answer } = await open({ canEdit: false });
    expect(editorIn(container).isEditable).toBe(false);
    expect(container.querySelector("[data-drag-handle]")).toBeNull();
    answer(stored(9, "Hello", "World, edited elsewhere", { canEdit: true }));
    await until(() => editorIn(container).isEditable);
    const editor = editorIn(container);
    expect(editor.state.doc.textContent).toBe("HelloWorld, edited elsewhere");
    cursorAtEndOf(editor, "p1");
    expect(pressKey(editor, "ArrowDown", { ctrlKey: true, shiftKey: true })).toBe(true);
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(body(0).baseVersion).toBe(9);
    expect(body(0).blocks.map((b) => b.id)).toEqual(["p2", "p1"]);
    expect(JSON.stringify(body(0).blocks)).toContain("edited elsewhere");
  });

  it("access lost while an edit is pending stops as forbidden; the text stays and leaving asks", async () => {
    const { editor, container, answer } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    answer(stored(7, "Hello", "World", { canEdit: false }));
    await advance();
    expect(
      screen.getByText("This page could not be saved: you can no longer edit it. Your text is still here; copy what you need, then reload."),
    ).toBeTruthy();
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(container.textContent).toContain("Hello!");
    expect(editorIn(container).isEditable).toBe(false);
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("access lost with nothing pending: a read-only editor, built again", async () => {
    const { container, answer } = await open();
    answer(stored(7, "Hello", "World", { canEdit: false }));
    await until(() => !editorIn(container).isEditable);
    expect(status()).toBe("Read-only");
    expect(container.querySelector("[data-drag-handle]")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("C3 — leaving the page and coming back", () => {
  it("leaving while Offline: closing the tab asks, and the save goes on (online event, retry timer)", async () => {
    for (let i = 0; i < 3; i++) net.reply("network");
    const { editor, unmount } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(beforeUnloadAsks()).toBe(true);
    unmount(); // in-app navigation to another page
    await advance();
    expect(beforeUnloadAsks()).toBe(true);
    window.dispatchEvent(new Event("online"));
    await advance();
    expect(net.puts().length).toBeGreaterThanOrEqual(2);
    // The retry timer goes on too, until the network answers.
    await advance(60_000);
    expect(textOf(lastBody(), "p1")).toContain("Hello!");
    expect(lastBody().baseVersion).toBe(7);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("coming back while Offline attaches to the saver: the text is there, Offline, and the save continues", async () => {
    for (let i = 0; i < 5; i++) net.reply("network");
    const first = await open();
    cursorAtEndOf(first.editor, "p1");
    typeText(first.editor, "!");
    await advance(2_000);
    first.unmount();
    await advance();
    const reads = net.pageReads().length;
    const second = await open();
    expect(second.editor.state.doc.textContent).toBe("Hello!World");
    expect(second.editor.isEditable).toBe(true);
    expect(net.pageReads()).toHaveLength(reads); // built from the saver, not from an answer
    await advance();
    expect(status()).toBe("Offline");
    cursorAtEndOf(second.editor, "p2");
    typeText(second.editor, "?");
    await advance(90_000);
    expect(lastBody().baseVersion).toBe(7);
    expect(textOf(lastBody(), "p1")).toContain("Hello!");
    expect(textOf(lastBody(), "p2")).toContain("World?");
    expect(status()).toBe("Saved");
  });

  it("coming back to a save that stopped with unsaved text shows that text, read-only, with the reason", async () => {
    net.reply(refusal(400, "INVALID_BLOCK_CONTENT"));
    const first = await open();
    cursorAtEndOf(first.editor, "p1");
    typeText(first.editor, "!");
    await advance(2_000);
    first.unmount();
    await advance();
    expect(beforeUnloadAsks()).toBe(true);
    const second = await open();
    expect(second.editor.state.doc.textContent).toBe("Hello!World");
    expect(second.editor.isEditable).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain("This page could not be saved: the server refused the change.");
  });

  it("coming back before the answer: waits for it, then opens from a page read after it, at the stored version", async () => {
    let answer: (r: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const qc = testClient();
    net.serve(stored(7));
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const first = mountRoute(qc);
    await until(() => editorElement(first.container) !== null);
    const editor = editorIn(first.container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    first.unmount();
    await advance();
    const second = mountRoute(qc);
    await advance();
    await advance();
    expect(editorElement(second.container)).toBeNull(); // not built from the cache while the save is out
    expect(beforeUnloadAsks()).toBe(true);
    const readsBefore = net.pageReads().length;
    net.serve(stored(8, "Hello!"));
    answer(jsonResponse(200, { success: true, data: { version: 8 } }));
    await until(() => editorElement(second.container) !== null);
    expect(net.pageReads().length).toBeGreaterThan(readsBefore);
    const again = editorIn(second.container);
    expect(again.state.doc.textContent).toBe("Hello!World");
    cursorAtEndOf(again, "p2");
    typeText(again, "?");
    await advance(2_000);
    expect(lastBody().baseVersion).toBe(8);
  });

  it("two pages opened one after another in one component: each save goes to its own page with its own content", async () => {
    let answer: (r: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const pageA = stored(7);
    const pageB = pageDTO([row("q1", "paragraph", { text: "Bee" }, 0, { pageId: "page-2" })], { id: "page-2", contentVersion: 40 });
    net.serve(pageA);
    net.serve(pageB);
    const qc = testClient();
    const view = render(
      <QueryClientProvider client={qc}>
        <PageDocEditor page={pageA} mode="rest" />
      </QueryClientProvider>,
    );
    await until(() => editorElement(view.container) !== null);
    const a = editorIn(view.container);
    cursorAtEndOf(a, "p1");
    typeText(a, "A");
    await advance(2_000);
    typeText(a, "A");
    view.rerender(
      <QueryClientProvider client={qc}>
        <PageDocEditor page={pageB} mode="rest" />
      </QueryClientProvider>,
    );
    await until(() => editorElement(view.container) !== null && editorIn(view.container).state.doc.textContent === "Bee");
    const b = editorIn(view.container);
    cursorAtEndOf(b, "q1");
    typeText(b, "B");
    answer(jsonResponse(200, { success: true, data: { version: 8 } }));
    await advance(2_000);
    await advance();
    const toA = net.puts().filter((put) => put.url.endsWith("/pages/page-1/document"));
    const toB = net.puts().filter((put) => put.url.endsWith("/pages/page-2/document"));
    expect(toA).toHaveLength(2);
    expect((toA[1]!.body as SaveDocumentInput).baseVersion).toBe(8);
    expect(textOf(toA[1]!.body as SaveDocumentInput, "p1")).toContain("HelloAA");
    expect(toB).toHaveLength(1);
    expect((toB[0]!.body as SaveDocumentInput).baseVersion).toBe(40);
    expect(textOf(toB[0]!.body as SaveDocumentInput, "q1")).toContain("BeeB");
  });

  it("a change of user drops what was kept: nothing of one user is sent as another, and the tab no longer asks", async () => {
    for (let i = 0; i < 3; i++) net.reply("network");
    const { editor, unmount } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    unmount();
    await advance();
    const puts = net.puts().length;
    setSessionOwner("someone-else");
    window.dispatchEvent(new Event("online"));
    await advance(120_000);
    expect(net.puts()).toHaveLength(puts);
    expect(beforeUnloadAsks()).toBe(false);
  });
});

describe("I1 — newer content from the server", () => {
  it("opens from an answer read after mount, not from a stale cache", async () => {
    const qc = testClient();
    qc.setQueryData(["pages", "detail", "page-1"], stored(7, "Old"));
    net.serve(stored(9, "New"));
    const view = render(
      <QueryClientProvider client={qc}>
        <PageDocEditor page={stored(7, "Old")} mode="rest" />
      </QueryClientProvider>,
    );
    await until(() => editorElement(view.container) !== null);
    const editor = editorIn(view.container);
    expect(editor.state.doc.textContent).toBe("NewWorld");
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(body(0).baseVersion).toBe(9);
  });

  it("newer content while nothing is pending builds the editor again and says so", async () => {
    const { container, answer } = await open();
    const first = editorIn(container);
    answer(pageDTO([row("p1", "paragraph", { text: "Restored" }, 0)], { contentVersion: 12 }));
    await until(() => editorIn(container) !== first);
    expect(editorIn(container).state.doc.textContent).toBe("Restored");
    expect(screen.getByText("The page was reloaded.")).toBeTruthy();
    const editor = editorIn(container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(body(0).baseVersion).toBe(12);
  });

  it("the same content at a newer version is taken silently", async () => {
    const { container, answer } = await open();
    answer(stored(10));
    await advance();
    await advance();
    expect(screen.queryByText("The page was reloaded.")).toBeNull();
    const editor = editorIn(container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(body(0).baseVersion).toBe(10);
  });

  it("newer content while something is pending is left alone: the next save answers for it", async () => {
    net.reply(refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor, container, answer } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    answer(pageDTO([row("p1", "paragraph", { text: "Restored" }, 0)], { contentVersion: 12 }));
    await advance();
    expect(editorIn(container)).toBe(editor);
    expect(editor.state.doc.textContent).toBe("HelloxWorld");
    await advance(2_000);
    expect(body(0).baseVersion).toBe(7);
    await advance();
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeTruthy();
  });

  it("the editor's own saves never rebuild it, nor does an answer older than its last save", async () => {
    net.setNextVersion(8);
    const qc = testClient();
    net.serve(stored(7));
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const view = mountRoute(qc);
    await until(() => editorElement(view.container) !== null);
    const editor = editorIn(view.container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    await advance();
    expect(net.puts()).toHaveLength(1);
    // The save put version 8 into the cache, and a refetch sent before it answered lands now.
    act(() => {
      qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    });
    await advance();
    expect(editorIn(view.container)).toBe(editor);
    expect(editor.state.doc.textContent).toBe("Hello!World");
    expect(screen.queryByText("The page was reloaded.")).toBeNull();
    typeText(editor, "?");
    await advance(2_000);
    expect(body(1).baseVersion).toBe(8);
  });
});

describe("I4 — a request that never answers", () => {
  it("is given up after 30 s: Offline, and sent again", async () => {
    net.reply(() => new Promise<Response>(() => {}));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(net.puts()[0]!.signal).toBeInstanceOf(AbortSignal);
    typeText(editor, "more");
    await advance(29_000);
    expect(status()).toBe("Saving…");
    await advance(1_000);
    await until(() => status() === "Offline");
    await advance(1_000);
    await until(() => net.puts().length === 2);
    expect(textOf(body(1), "p1")).toContain("Hello!more");
    await advance();
    expect(status()).toBe("Saved");
  });

  it("a keepalive request, sent as the tab goes away, is given up after 30 s too: Offline, and sent again (R3)", async () => {
    net.reply(() => new Promise<Response>(() => {}));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    window.dispatchEvent(new Event("pagehide"));
    await advance();
    expect(net.puts()).toHaveLength(1);
    expect(net.puts()[0]!.keepalive).toBe(true);
    expect(net.puts()[0]!.signal).toBeInstanceOf(AbortSignal);
    await advance(29_000);
    expect(status()).toBe("Saving…");
    await advance(1_000);
    await until(() => status() === "Offline");
    await advance(1_000);
    await until(() => net.puts().length === 2);
    expect(textOf(body(1), "p1")).toContain("Hello!");
    await until(() => status() === "Saved");
  });
});

describe("I5 — a whiteboard created by the server", () => {
  const whiteboardRow = (position: number) => row("wb1", "whiteboard", {}, position, { props: { whiteboardId: "w1" } });
  const withEmpty = (version: number, p2 = "World") =>
    pageDTO([row("p1", "paragraph", { text: "Hello" }, 0), row("e1", "paragraph", "", 1), row("p2", "paragraph", { text: p2 }, 2)], { contentVersion: version });
  const afterCreation = (version: number, p2 = "World") =>
    pageDTO([row("p1", "paragraph", { text: "Hello" }, 0), whiteboardRow(1), row("e1", "paragraph", "", 2), row("p2", "paragraph", { text: p2 }, 3)], {
      contentVersion: version,
    });
  const createdAnswer = () =>
    jsonResponse(200, { success: true, data: { whiteboard: { id: "w1" }, block: { id: "wb1", pageId: "page-1", type: "whiteboard", position: 1, props: { whiteboardId: "w1" } } } });

  async function chooseWhiteboard(editor: ReturnType<typeof editorIn>) {
    cursorAtEndOf(editor, "e1");
    typeText(editor, "/");
    await advance();
    fireEvent.change(screen.getByRole("combobox", { name: "Insert a block" }), { target: { value: "Whiteboard" } });
    fireEvent.click(screen.getByRole("option", { name: "Whiteboard" }));
  }

  function holdsWhiteboard(editor: ReturnType<typeof editorIn>): boolean {
    let found = false;
    editor.state.doc.forEach((node) => {
      if (node.attrs.blockId === "wb1") found = true;
    });
    return found;
  }

  it("inserts the server's block, takes its version, keeps typing made meanwhile, and the refetch does not rebuild", async () => {
    const qc = testClient();
    net.serve(withEmpty(7));
    qc.setQueryData(["pages", "detail", "page-1"], withEmpty(7));
    const view = mountRoute(qc);
    await until(() => editorElement(view.container) !== null);
    const editor = editorIn(view.container);
    let created: (r: Response) => void = () => {};
    net.replyTo("POST", () => new Promise<Response>((resolve) => (created = resolve)));
    await chooseWhiteboard(editor);
    await until(() => net.calls.some((call) => call.method === "POST"));
    expect(net.calls.find((call) => call.method === "POST")!.body).toMatchObject({ blockPosition: 1 });
    // Typing while the server creates the whiteboard: kept, and sent after it.
    cursorAtEndOf(editor, "p2");
    typeText(editor, "?");
    await advance(5_000);
    expect(net.puts()).toHaveLength(0);
    net.serve(afterCreation(8));
    const readsBefore = net.pageReads().length;
    created(createdAnswer());
    await until(() => holdsWhiteboard(editor));
    // The detail was invalidated: the route read the page again, and the editor was not rebuilt.
    await until(() => net.pageReads().length >= readsBefore + 2);
    await advance();
    expect(editorIn(view.container)).toBe(editor);
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(body(0).baseVersion).toBe(8);
    expect(body(0).blocks.map((b) => b.id)).toEqual(["p1", "wb1", "p2"]);
    expect(textOf(body(0), "p2")).toContain("World?");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("someone else's write between the last save and the creation is a conflict: the server's rows stay as they are", async () => {
    const { editor } = await open({}, withEmpty(7).blocks);
    let created: (r: Response) => void = () => {};
    net.replyTo("POST", () => new Promise<Response>((resolve) => (created = resolve)));
    await chooseWhiteboard(editor);
    await until(() => net.calls.some((call) => call.method === "POST"));
    net.serve(afterCreation(9, "Someone else"));
    created(createdAnswer());
    await until(() => screen.queryByText("This page changed elsewhere. Reload to continue.") !== null);
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(holdsWhiteboard(editor)).toBe(false);
  });

  it("leaving during the creation leaves the server's row and the old document alone", async () => {
    const { editor, unmount } = await open({}, withEmpty(7).blocks);
    let created: (r: Response) => void = () => {};
    net.replyTo("POST", () => new Promise<Response>((resolve) => (created = resolve)));
    await chooseWhiteboard(editor);
    await until(() => net.calls.some((call) => call.method === "POST"));
    unmount();
    net.serve(afterCreation(8));
    created(createdAnswer());
    await advance();
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("an empty block chosen at is still replaced when the person typed elsewhere meanwhile (the position is found after the waits)", async () => {
    const { editor } = await open({}, withEmpty(7).blocks);
    let created: (r: Response) => void = () => {};
    net.replyTo("POST", () => new Promise<Response>((resolve) => (created = resolve)));
    await chooseWhiteboard(editor);
    await until(() => net.calls.some((call) => call.method === "POST"));
    // A new block above shifts every position.
    editor.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "Above" }] });
    net.serve(afterCreation(8));
    created(createdAnswer());
    await until(() => holdsWhiteboard(editor));
    expect(editor.state.doc.childCount).toBe(4);
    expect(editor.state.doc.child(2).attrs.blockId).toBe("wb1");
    expect(editor.state.doc.child(1).attrs.blockId).toBe("p1");
  });
});

describe("M2 — a body the browser cannot build", () => {
  it("stops with its own message, not the server's refusal, and sends nothing", async () => {
    const rows = [row("p1", "paragraph", { text: "Hello" }, 0), row("em", "embed", {}, 1, { props: { sourceType: "" } })];
    const { editor } = await open({}, rows);
    let pos = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs.blockId === "em") pos = offset;
    });
    // An island that names a text block type: no row can be built from it.
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "blockType", "paragraph"));
    await advance(2_000);
    await until(() => screen.queryByRole("alert") !== null);
    expect(screen.getByRole("alert").textContent).toContain(
      "This page could not be saved: part of it cannot be stored as it is. Your text is still here; copy what you need, then reload.",
    );
    expect(screen.getByRole("alert").textContent).not.toContain("refused");
    expect(net.puts()).toHaveLength(0);
    expect(beforeUnloadAsks()).toBe(true);
  });
});

describe("M4 — the editor's label and read-only state", () => {
  it("a read-only editor says so; an editable one does not", async () => {
    const readOnly = await open({ canEdit: false });
    expect(editorElement(readOnly.container)!.getAttribute("aria-readonly")).toBe("true");
    readOnly.unmount();
    const editable = await open();
    expect(editorElement(editable.container)!.getAttribute("aria-readonly")).toBeNull();
  });

  it("a stop makes the editor read-only for assistive technology too", async () => {
    net.reply(refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor, container } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    await until(() => editorElement(container)!.getAttribute("aria-readonly") === "true");
  });

  it("the label follows the title", async () => {
    const { container, answer, editor } = await open({ title: "Before" });
    expect(editorElement(container)!.getAttribute("aria-label")).toBe("Before, page content");
    answer(stored(7, "Hello", "World", { title: "After", canEdit: true }));
    await advance();
    expect(editorIn(container)).toBe(editor);
    await until(() => editorElement(container)!.getAttribute("aria-label") === "After, page content");
  });
});

// ─── Fix round 2 ────────────────────────────────────────────────────────────────

/** Postgres jsonb key order: shorter keys first, then bytewise. */
function jsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonb);
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(keys.map((key) => [key, jsonb((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** The rows the server holds after storing this body, read back through jsonb. */
function rowsThroughJsonb(input: SaveDocumentInput, before: PageBlockDTO[]): PageBlockDTO[] {
  const byId = new Map(before.map((r) => [r.id, r]));
  return input.blocks.map((b, position) => {
    if ("opaque" in b) return { ...byId.get(b.id)!, position };
    return row(b.id, b.type, jsonb(b.content), position, { props: jsonb(b.props ?? {}) as PageBlockDTO["props"], direction: (b.direction ?? "auto") as PageBlockDTO["direction"] });
  });
}

async function slashChoose(editor: ReturnType<typeof editorIn>, at: string, label: string) {
  cursorAtEndOf(editor, at);
  typeText(editor, "/");
  await advance();
  fireEvent.change(screen.getByRole("combobox", { name: "Insert a block" }), { target: { value: label } });
  fireEvent.click(screen.getByRole("option", { name: label }));
}

const CONFLICT = "This page changed elsewhere. Reload to continue.";

describe("R1 — a body read back through the database is the same body", () => {
  const start = () => [
    row("p1", "paragraph", { text: "Hello" }, 0),
    row("e1", "paragraph", "", 1),
    row("e2", "paragraph", "", 2),
    row("p2", "paragraph", { text: "World" }, 3),
  ];

  it("a whiteboard after a Guidance block: the rows with reordered keys are what this editor stored", async () => {
    const rows0 = start();
    const { editor } = await open({}, rows0);
    await slashChoose(editor, "e1", "Guidance");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    const storedRows = rowsThroughJsonb(body(0), rows0);
    net.serve(pageDTO(storedRows, { contentVersion: 100 }));
    await advance();
    net.replyTo("POST", () =>
      Promise.resolve(
        jsonResponse(200, { success: true, data: { whiteboard: { id: "w1" }, block: { id: "wb1", pageId: "page-1", type: "whiteboard", position: 2, props: { whiteboardId: "w1" } } } }),
      ),
    );
    const wb = row("wb1", "whiteboard", {}, 0, { props: { whiteboardId: "w1" } });
    const at = storedRows.findIndex((r) => r.id === "e2");
    net.serve(pageDTO([...storedRows.slice(0, at), wb, ...storedRows.slice(at)].map((r, i) => ({ ...r, position: i })), { contentVersion: 101 }));
    await slashChoose(editor, "e2", "Whiteboard");
    await until(() => net.calls.some((c) => c.method === "POST"));
    let inserted = false;
    await until(() => {
      editor.state.doc.forEach((node) => {
        if (node.attrs.blockId === "wb1") inserted = true;
      });
      return inserted || screen.queryByText(CONFLICT) !== null;
    });
    expect(screen.queryByText(CONFLICT)).toBeNull();
    expect(inserted).toBe(true);
  });

  it("a lost answer after a Guidance block is recognised through reordered keys", async () => {
    const rows0 = start();
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open({}, rows0);
    await slashChoose(editor, "e1", "Guidance");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    net.serve(pageDTO(rowsThroughJsonb(body(0), rows0), { contentVersion: 8 }));
    cursorAtEndOf(editor, "p2");
    typeText(editor, "!");
    await advance(1_000);
    await until(() => net.puts().length >= 3 || screen.queryByText(CONFLICT) !== null);
    expect(screen.queryByText(CONFLICT)).toBeNull();
    expect(body(2).baseVersion).toBe(8);
    expect(textOf(body(2), "p2")).toContain("World!");
  });
});

describe("R2 — nothing is 'Saved' while a lost send is unresolved", () => {
  it("lost answer, then undo back to the loaded text: the undo is sent and stored, 'Saved' only after", async () => {
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    // The server stored "Hellox" at 8; only the answer was lost.
    net.serve(stored(8, "Hellox"));
    const end = editor.state.selection.from;
    editor.commands.deleteRange({ from: end - 1, to: end });
    expect(editor.state.doc.textContent).toBe("HelloWorld");
    await advance();
    expect(status()).toBe("Offline");
    expect(beforeUnloadAsks()).toBe(true);
    // The retry sends the undone text; the server's conflict and the read-back settle what it holds.
    await advance(1_000);
    await until(() => net.puts().length === 3);
    expect(body(1).baseVersion).toBe(7);
    expect(body(2).baseVersion).toBe(8);
    expect(textOf(body(2), "p1")).toContain('"Hello"');
    await until(() => status() === "Saved");
    expect(beforeUnloadAsks()).toBe(false);
  });
});

describe("a stop whose server holds something else", () => {
  it("a conflict after an undo back to the stored text: the server holds another page, so leaving still asks", async () => {
    let answer: (r: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    const end = editor.state.selection.from;
    editor.commands.deleteRange({ from: end - 1, to: end });
    answer(jsonResponse(409, { success: false, error: { code: "PAGE_VERSION_CONFLICT", message: "conflict" } }));
    await until(() => screen.queryByText(CONFLICT) !== null);
    expect(beforeUnloadAsks()).toBe(true);
  });
});

describe("R3 — coming back while an earlier save has not answered", () => {
  it("shows the earlier saver's state, never 'Saved', and after 5 s the text, which is then stored", async () => {
    net.reply(() => new Promise<Response>(() => {}));
    const qc = testClient();
    net.serve(stored(7));
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const first = mountRoute(qc);
    await until(() => editorElement(first.container) !== null);
    const editor = editorIn(first.container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    // An in-app leave before the 2 s debounce.
    first.unmount();
    await advance();
    expect(net.puts()).toHaveLength(1);
    const second = mountRoute(qc);
    await advance(1_000);
    expect(editorElement(second.container)).toBeNull();
    expect(status()).toBe("Saving…");
    await advance(4_000);
    await until(() => editorElement(second.container) !== null);
    expect(editorIn(second.container).state.doc.textContent).toBe("Hello!World");
    expect(status()).toBe("Saving…");
    await advance(25_000);
    await until(() => status() === "Offline");
    await advance(1_000);
    await until(() => net.puts().length === 2);
    expect(textOf(body(1), "p1")).toContain("Hello!");
    await until(() => status() === "Saved");
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("while it waits, the text shown in the editor's place is the earlier saver's, not the route's older answer", async () => {
    net.reply(() => new Promise<Response>(() => {}));
    const qc = testClient();
    net.serve(stored(7));
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const first = mountRoute(qc);
    await until(() => editorElement(first.container) !== null);
    const editor = editorIn(first.container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, " again");
    first.unmount();
    await advance();
    expect(net.puts()).toHaveLength(1);
    const second = mountRoute(qc);
    await advance(1_000);
    expect(editorElement(second.container)).toBeNull();
    const placeholder = second.container.querySelector("[data-page-doc-placeholder]");
    expect(placeholder).not.toBeNull();
    expect(placeholder?.textContent).toContain("Hello again");
  });

  it("attaches at once when the earlier save goes Offline while the page waits", async () => {
    let fail: (error: Error) => void = () => {};
    net.reply(() => new Promise<Response>((_, reject) => (fail = reject)));
    const qc = testClient();
    net.serve(stored(7));
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const first = mountRoute(qc);
    await until(() => editorElement(first.container) !== null);
    const editor = editorIn(first.container);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    first.unmount();
    const second = mountRoute(qc);
    await advance(1_000);
    expect(editorElement(second.container)).toBeNull();
    fail(new TypeError("Failed to fetch"));
    await until(() => editorElement(second.container) !== null);
    expect(editorIn(second.container).state.doc.textContent).toBe("Hello!World");
    expect(status()).toBe("Offline");
  });

  it("before anything is known the status is empty", async () => {
    net.replyTo("GET", () => new Promise<Response>(() => {}));
    const qc = testClient();
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    const view = mountRoute(qc);
    await advance(1_000);
    expect(editorElement(view.container)).toBeNull();
    expect(status()).toBe("");
  });
});

describe("R4 — a sign-out keeps the text; only another person drops it", () => {
  async function offlineWithText() {
    for (let i = 0; i < 3; i++) net.reply("network");
    const opened = await open();
    cursorAtEndOf(opened.editor, "p1");
    typeText(opened.editor, "!");
    await advance(2_000);
    return opened;
  }

  it("no owner: nothing is sent and leaving asks; the same person back: the save goes on", async () => {
    const { container } = await offlineWithText();
    act(() => setSessionOwner(null));
    const n = net.puts().length;
    window.dispatchEvent(new Event("online"));
    await advance(60_000);
    expect(net.puts().length - n).toBe(0);
    expect(beforeUnloadAsks()).toBe(true);
    expect(container.textContent).toContain("Hello!");
    act(() => setSessionOwner(`user-${owner}`));
    window.dispatchEvent(new Event("online"));
    await advance(60_000);
    expect(textOf(lastBody(), "p1")).toContain("Hello!");
    await until(() => !beforeUnloadAsks());
  });

  it("no owner, then another person: nothing is sent and the text is dropped", async () => {
    await offlineWithText();
    act(() => setSessionOwner(null));
    const n = net.puts().length;
    act(() => setSessionOwner("someone-else"));
    window.dispatchEvent(new Event("online"));
    await advance(60_000);
    expect(net.puts().length - n).toBe(0);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("the app's sign-out asks first while anything is pending, in the app's dialog; cancelling keeps it, confirming drops it", async () => {
    await offlineWithText();
    const confirm = vi.spyOn(window, "confirm");
    const first = confirmDiscardingUnsavedWork();
    await advance();
    expect(questionDialog()?.textContent).toContain("Your latest changes are not saved. Sign out anyway and lose them?");
    answerWith("Keep editing");
    await expect(first).resolves.toBe(false);
    expect(beforeUnloadAsks()).toBe(true);
    const second = confirmDiscardingUnsavedWork();
    await advance();
    answerWith("Sign out");
    await expect(second).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("with nothing pending the sign-out does not ask", async () => {
    await open();
    await expect(confirmDiscardingUnsavedWork()).resolves.toBe(true);
    expect(questionDialog()).toBeNull();
  });
});

describe("R6 — a saver never attached is not kept", () => {
  it("leaves no trace in the registry; an attached one leaves once closed with nothing pending", () => {
    const before = trackedSaverCount();
    const doc = blocksToDoc([]);
    const saver = createSaver({ pageId: "page-r6", initialDoc: doc, baseVersion: 1 });
    expect(trackedSaverCount()).toBe(before);
    const detach = attachSaver(saver, { document: () => doc, giveNewIds: () => null });
    expect(trackedSaverCount()).toBe(before + 1);
    detach();
    expect(trackedSaverCount()).toBe(before);
  });

  it("a saver made while nobody is signed in is the last signed-in person's: its save goes as that person only", async () => {
    setSessionOwner("person-a");
    setSessionOwner(null);
    const owners: Array<string | undefined> = [];
    const doc = blocksToDoc([]);
    const changed = blocksToDoc([{ id: "p1", type: "paragraph", content: { type: "paragraph", content: [{ type: "text", text: "typed" }] }, props: {}, direction: "auto" }]);
    const saver = createSaver({
      pageId: "page-owner",
      initialDoc: doc,
      baseVersion: 1,
      send: async (_pageId, _input, opts) => {
        owners.push(opts.owner);
        return { version: 2 };
      },
    });
    const detach = attachSaver(saver, { document: () => changed, giveNewIds: () => null });
    saver.onDocChange(changed);
    await advance(5_000);
    expect(owners).toEqual([]);
    act(() => setSessionOwner("person-a"));
    await advance(0);
    expect(owners).toEqual(["person-a"]);
    detach();
  });
});

describe("R7 — a whiteboard created but not read back", () => {
  it("says it was created and that a reload shows it", async () => {
    const { editor } = await open({}, [row("p1", "paragraph", { text: "Hello" }, 0), row("e1", "paragraph", "", 1)]);
    net.replyTo("POST", () =>
      Promise.resolve(
        jsonResponse(200, { success: true, data: { whiteboard: { id: "w1" }, block: { id: "wb1", pageId: "page-1", type: "whiteboard", position: 1, props: { whiteboardId: "w1" } } } }),
      ),
    );
    net.replyTo("GET", "network", "network");
    await slashChoose(editor, "e1", "Whiteboard");
    await until(() => screen.queryByText("The whiteboard was created. Reload the page to see it.") !== null);
    expect(screen.queryByText("The whiteboard could not be created. Try again.")).toBeNull();
  });
});

describe("F1 — a stop while a save is still out", () => {
  it("access lost while a PUT is out and the person undid: the PUT stores the typed text, so leaving asks", async () => {
    let answer: (r: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor, answer: route } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    const end = editor.state.selection.from;
    editor.commands.deleteRange({ from: end - 1, to: end });
    route(stored(7, "Hello", "World", { canEdit: false }));
    await advance();
    // The server may hold "Hellox" while the screen shows "Hello": leaving asks.
    expect(beforeUnloadAsks()).toBe(true);
    answer(jsonResponse(200, { success: true, data: { version: 8 } }));
    await advance();
    await advance(60_000);
    expect(editor.state.doc.textContent).toBe("HelloWorld");
    expect(beforeUnloadAsks()).toBe(true);
    expect(net.puts()).toHaveLength(1);
  });

  it("access lost while a PUT is out: once it answers with what is on the screen, leaving no longer asks", async () => {
    let answer: (r: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor, answer: route } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    route(stored(7, "Hello", "World", { canEdit: false }));
    await advance();
    expect(beforeUnloadAsks()).toBe(true);
    answer(jsonResponse(200, { success: true, data: { version: 8 } }));
    await until(() => !beforeUnloadAsks());
    expect(net.puts()).toHaveLength(1);
  });

  it("access lost while the page is read after a conflict: asks until the read shows the screen is stored", async () => {
    net.reply("network", refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor, answer: route } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance(2_000);
    expect(status()).toBe("Offline");
    let read: (r: Response) => void = () => {};
    net.replyTo("GET", () => new Promise<Response>((resolve) => (read = resolve)));
    const reads = net.pageReads().length;
    await advance(1_000);
    await until(() => net.pageReads().length === reads + 1);
    route(stored(7, "Hello", "World", { canEdit: false }));
    await advance();
    expect(beforeUnloadAsks()).toBe(true);
    read(jsonResponse(200, { success: true, data: stored(8, "Hellox") }));
    await until(() => !beforeUnloadAsks());
    expect(net.puts()).toHaveLength(2);
  });
});

describe("F2 — a whiteboard created whose page could not be read back", () => {
  const start = () => [row("p1", "paragraph", { text: "Hello" }, 0), row("e1", "paragraph", "", 1), row("p2", "paragraph", { text: "World" }, 2)];
  const afterCreation = (version: number, p2 = "World") =>
    pageDTO(
      [
        row("p1", "paragraph", { text: "Hello" }, 0),
        row("wb1", "whiteboard", {}, 1, { props: { whiteboardId: "w1" } }),
        row("e1", "paragraph", "", 2),
        row("p2", "paragraph", { text: p2 }, 3),
      ],
      {
        contentVersion: version,
      },
    );
  const created = () =>
    Promise.resolve(
      jsonResponse(200, { success: true, data: { whiteboard: { id: "w1" }, block: { id: "wb1", pageId: "page-1", type: "whiteboard", position: 1, props: { whiteboardId: "w1" } } } }),
    );
  const UNREAD = "The whiteboard was created. Reload the page to see it.";
  const holds = (editor: ReturnType<typeof editorIn>, id: string) => {
    let found = false;
    editor.state.doc.forEach((node) => {
      if (node.attrs.blockId === id) found = true;
    });
    return found;
  };

  it("is never 'Saved' until the page is read; the read is tried again and the whiteboard is then shown", async () => {
    const { editor } = await open({}, start());
    net.replyTo("POST", created);
    net.replyTo("GET", "network", "network", "network");
    await slashChoose(editor, "e1", "Whiteboard");
    await until(() => screen.queryByText(UNREAD) !== null);
    await advance();
    expect(status()).toBe("Offline");
    expect(holds(editor, "wb1")).toBe(false);
    // The first retry (after 1 s) fails too; the next (2 s later) reads the page.
    net.serve(afterCreation(9));
    await advance(1_000);
    await advance();
    expect(holds(editor, "wb1")).toBe(false);
    expect(screen.queryByText(UNREAD)).not.toBeNull();
    await advance(2_000);
    await until(() => holds(editor, "wb1"));
    expect(screen.queryByText(UNREAD)).toBeNull();
    // The whiteboard took the empty block's place: that is saved, at the version read.
    await advance(2_000);
    await until(() => net.puts().length === 1);
    expect(body(0).baseVersion).toBe(9);
    expect(body(0).blocks.map((b) => b.id)).toEqual(["p1", "wb1", "p2"]);
    await until(() => status() === "Saved");
    cursorAtEndOf(editor, "p2");
    typeText(editor, "?");
    await advance(2_000);
    await until(() => net.puts().length === 2);
    expect(body(1).baseVersion).toBe(100);
    expect(textOf(body(1), "p2")).toContain("World?");
    expect(screen.queryByText(CONFLICT)).toBeNull();
  });

  it("typing while the page cannot be read is kept and sent after the read, at the read version", async () => {
    const { editor } = await open({}, start());
    net.replyTo("POST", created);
    net.replyTo("GET", "network", "network");
    await slashChoose(editor, "e1", "Whiteboard");
    await until(() => screen.queryByText(UNREAD) !== null);
    cursorAtEndOf(editor, "p2");
    typeText(editor, "!");
    expect(beforeUnloadAsks()).toBe(true);
    // The typing does not hurry the read: nothing is sent before it.
    net.replyTo("GET", "network");
    await advance(2_000);
    expect(net.puts()).toHaveLength(0);
    expect(status()).toBe("Offline");
    net.serve(afterCreation(9));
    // The online event reads at once.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await until(() => holds(editor, "wb1"));
    await advance(2_000);
    await until(() => net.puts().length === 1);
    expect(body(0).baseVersion).toBe(9);
    expect(textOf(body(0), "p2")).toContain("World!");
    await until(() => status() === "Saved");
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("a read showing someone else's write is a conflict: the server's rows stay as they are", async () => {
    const { editor } = await open({}, start());
    net.replyTo("POST", created);
    net.replyTo("GET", "network", "network");
    await slashChoose(editor, "e1", "Whiteboard");
    await until(() => screen.queryByText(UNREAD) !== null);
    net.serve(afterCreation(9, "Someone else"));
    await advance(1_000);
    await until(() => screen.queryByText(CONFLICT) !== null);
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(holds(editor, "wb1")).toBe(false);
  });
});

describe("T101 — an ended sign-in is not Offline", () => {
  const ENDED = "Your session has ended. Sign in to keep editing.";

  function jwt(sub: string): string {
    const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    return `${encode({ alg: "RS256" })}.${encode({ sub })}.signature`;
  }

  afterEach(() => {
    setTokenGetter(async () => null);
  });

  async function refusedWithText() {
    net.reply(refusal(401, "UNAUTHORIZED"));
    const opened = await open();
    cursorAtEndOf(opened.editor, "p1");
    typeText(opened.editor, "!");
    await advance(2_000);
    await until(() => status() === "Session ended");
    return opened;
  }

  it("a 401 on a save says so, with a link that opens sign-in in a new tab; the text stays and leaving asks", async () => {
    const { container, editor } = await refusedWithText();
    expect(screen.getByText(ENDED)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/sign-in");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(status()).not.toBe("Offline");
    expect(container.textContent).toContain("Hello!");
    expect(editor.isEditable).toBe(true);
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("the save goes on once the person is signed in again (the tab gets the focus back), and the message goes", async () => {
    await refusedWithText();
    const n = net.puts().length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => net.puts().length === n + 1);
    expect(textOf(lastBody(), "p1")).toContain("Hello!");
    await until(() => status() === "Saved");
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("goes on as the same person only: with another person's sign-in nothing is sent, and that person drops it", async () => {
    await refusedWithText();
    const n = net.puts().length;
    // Another person signed in in another tab; this tab has not heard of it yet.
    setTokenGetter(async () => jwt("someone-else"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(60_000);
    expect(net.puts()).toHaveLength(n);
    expect(status()).toBe("Session ended");
    act(() => setSessionOwner("someone-else"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(60_000);
    expect(net.puts()).toHaveLength(n);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("the same person's sign-in sends it", async () => {
    await refusedWithText();
    const n = net.puts().length;
    setTokenGetter(async () => jwt(`user-${owner}`));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => net.puts().length === n + 1);
    expect(net.puts()[n]?.headers["Authorization"]).toBe(`Bearer ${jwt(`user-${owner}`)}`);
    await until(() => status() === "Saved");
  });

  it("a network failure after it is Offline again, not Session ended", async () => {
    await refusedWithText();
    net.reply("network");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => status() === "Offline");
    expect(screen.queryByText(ENDED)).toBeNull();
  });

  it("nobody signed in with text not stored: Session ended and the message, not Offline", async () => {
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    act(() => setSessionOwner(null));
    await advance(2_000);
    expect(status()).toBe("Session ended");
    expect(screen.getByText(ENDED)).toBeInTheDocument();
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("a read of the page refused with 401: the page stays on the screen, read-only, with the message; read again on focus", async () => {
    net.replyTo("GET", refusal(401, "UNAUTHORIZED"));
    const rendered = renderEditor(blocks());
    await until(() => screen.queryByText(ENDED) !== null);
    expect(screen.queryByText("This page could not be loaded.")).toBeNull();
    await until(() => editorElement(rendered.container) !== null);
    expect(rendered.container.textContent).toContain("Hello");
    expect(editorIn(rendered.container).isEditable).toBe(false);
    expect(status()).toBe("Session ended");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => screen.queryByText(ENDED) === null);
    await until(() => editorElement(rendered.container) !== null && editorIn(rendered.container).isEditable);
    expect(status()).not.toBe("Session ended");
  });

  it("the read made again reads the page, also after the route's own read failed (a failed read is not a fresh answer)", async () => {
    const qc = testClient();
    qc.setQueryData(["pages", "detail", "page-1"], stored(7));
    // The editor's read and the route's read are both refused: the sign-in ended.
    net.replyTo("GET", refusal(401, "UNAUTHORIZED"), refusal(401, "UNAUTHORIZED"));
    const { container } = mountRoute(qc);
    await until(() => screen.queryByText(ENDED) !== null);
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["pages", "detail", "page-1"] });
    });
    expect(qc.getQueryState(["pages", "detail", "page-1"])?.status).toBe("error");
    // Signed in again; meanwhile someone else changed the page.
    net.serve(stored(9, "Hello", "Newer"));
    const reads = net.calls.filter((call) => call.method === "GET").length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await until(() => screen.queryByText(ENDED) === null);
    await until(() => editorElement(container) !== null && editorIn(container).isEditable);
    expect(net.calls.filter((call) => call.method === "GET").length).toBeGreaterThan(reads);
    expect(container.textContent).toContain("Newer");
  });
});
