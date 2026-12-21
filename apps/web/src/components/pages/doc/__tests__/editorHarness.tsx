/**
 * Mounts `PageDocEditor` with the real API client over a stubbed `fetch`, for
 * the editor tests in this folder. Not a test file itself.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePage } from "../../../../hooks/usePages";
import { setSessionOwner } from "../../../../lib/session-owner";
import type { Editor } from "@tiptap/core";
import type { PageBlockDTO, PageDTO } from "@axon/shared-types";
import { vi } from "vitest";
import { PageDocEditor } from "../PageDocEditor";
import { SaveStatus } from "../SaveStatus";
import { usePageSaveState } from "../pageSaveState";
import { QuestionHost } from "../../../ui/QuestionDialog";

export type FetchCall = { url: string; method: string; headers: Record<string, string>; body: unknown; keepalive: boolean; signal: unknown };

type Reply = { status: number; body: unknown } | "network" | (() => Promise<Response>);
type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

const PAGE_PATH = /\/pages\/([^/?#]+)$/;

export type Net = ReturnType<typeof stubFetch>;

/** The stub of the running test, so `renderEditor` can serve the page it renders. */
let currentNet: Net | null = null;

/**
 * A `fetch` stub that records every call and answers from a queue per method.
 * Defaults: a PUT answers 200 with the next version; a GET of a served page
 * (`GET /pages/:id`) answers with that page; anything else answers `{}`.
 */
export function stubFetch() {
  const calls: FetchCall[] = [];
  const queues: Record<Method, Reply[]> = { GET: [], PUT: [], POST: [], PATCH: [], DELETE: [] };
  const pages = new Map<string, PageDTO>();
  let nextVersion = 100;
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET") as Method;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const raw = init?.body;
    calls.push({
      url,
      method,
      headers,
      body: typeof raw === "string" ? (JSON.parse(raw) as unknown) : undefined,
      keepalive: init?.keepalive === true,
      signal: init?.signal,
    });
    const reply = queues[method]?.shift();
    if (reply === "network") throw new TypeError("Failed to fetch");
    if (typeof reply === "function") {
      const signal = init?.signal;
      if (signal === undefined || signal === null) return reply();
      // As a browser does: an aborted request fails, whatever the server does.
      return new Promise<Response>((resolve, reject) => {
        const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
        if (signal.aborted) abort();
        signal.addEventListener("abort", abort, { once: true });
        reply().then(resolve, reject);
      });
    }
    if (reply !== undefined) return jsonResponse(reply.status, reply.body);
    if (method === "PUT") return jsonResponse(200, { success: true, data: { version: nextVersion++ } });
    const pageId = method === "GET" ? PAGE_PATH.exec(url)?.[1] : undefined;
    const page = pageId === undefined ? undefined : pages.get(pageId);
    if (page !== undefined) return jsonResponse(200, { success: true, data: page });
    return jsonResponse(200, { success: true, data: {} });
  });
  vi.stubGlobal("fetch", fn);
  const net = {
    calls,
    puts: () => calls.filter((call) => call.method === "PUT"),
    /** The reads of a page (`GET /pages/:id`). */
    pageReads: (pageId = "page-1") => calls.filter((call) => call.method === "GET" && PAGE_PATH.exec(call.url)?.[1] === pageId),
    /** Queue the answers of the next PUTs, in order. */
    reply: (...next: Reply[]) => queues.PUT.push(...next),
    /** Queue the answers of the next requests of one method, in order. */
    replyTo: (method: Method, ...next: Reply[]) => queues[method].push(...next),
    /** What `GET /pages/:id` answers from now on. */
    serve: (page: PageDTO) => pages.set(page.id, page),
    setNextVersion: (version: number) => {
      nextVersion = version;
    },
  };
  currentNet = net;
  return net;
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function refusal(status: number, code: string, details?: unknown): { status: number; body: unknown } {
  return { status, body: { success: false, error: { code, message: code, ...(details === undefined ? {} : { details }) } } };
}

export function row(id: string, type: string, content: unknown, position: number, extra: Partial<PageBlockDTO> = {}): PageBlockDTO {
  return {
    id,
    pageId: "page-1",
    parentBlockId: null,
    type: type as PageBlockDTO["type"],
    content,
    props: {},
    position,
    direction: "auto",
    createdById: "u1",
    updatedById: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...extra,
  };
}

export function pageDTO(blocks: PageBlockDTO[], extra: Partial<PageDTO> = {}): PageDTO {
  return {
    id: "page-1",
    workspaceId: "ws-1",
    parentPageId: null,
    projectId: null,
    spaceId: null,
    title: "Doc",
    icon: null,
    coverImageUrl: null,
    ownerId: "u1",
    status: "draft",
    properties: {},
    sortOrder: 0,
    assignedToCompanyId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
    deletedById: null,
    contentVersion: 7,
    canEdit: true,
    blocks,
    ...extra,
  };
}

/** The editor and the save status the header would show, side by side. */
function WithStatus({ page }: { page: PageDTO }) {
  const [state, setState] = usePageSaveState(page.id);
  return (
    <>
      <div data-testid="header">{state !== null && <SaveStatus state={state} />}</div>
      <PageDocEditor page={page} mode="rest" onSaveState={setState} />
      <QuestionHost />
    </>
  );
}

export function testClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
}

/**
 * Renders the editor for a page the server holds as given: the page is in the
 * cache and `GET /pages/:id` answers with it.
 */
export function renderEditor(blocks: PageBlockDTO[], opts: { canEdit?: boolean; page?: Partial<PageDTO> } = {}) {
  const client = testClient();
  const page = pageDTO(blocks, { canEdit: opts.canEdit ?? true, ...opts.page });
  client.setQueryData(["pages", "detail", page.id], page);
  currentNet?.serve(page);
  const result = render(
    <QueryClientProvider client={client}>
      <WithStatus page={page} />
    </QueryClientProvider>,
  );
  return {
    ...result,
    client,
    page,
    /** The page route's next answer: the editor receives this page. */
    answer: (next: PageDTO) =>
      result.rerender(
        <QueryClientProvider client={client}>
          <WithStatus page={next} />
        </QueryClientProvider>,
      ),
  };
}

/** The page route as it renders the editor: from the cached query of the page. */
export function RouteLike({ pageId }: { pageId: string }) {
  const query = usePage(pageId);
  const [state, setState] = usePageSaveState(pageId);
  if (query.data === undefined) return null;
  return (
    <>
      <div data-testid="header">{state !== null && <SaveStatus state={state} />}</div>
      <PageDocEditor page={query.data} fresh={query.isFetchedAfterMount} mode="rest" onSaveState={setState} />
      <QuestionHost />
    </>
  );
}

/** The ProseMirror element of the rendered editor, or null while it is not built. */
export function editorElement(container: HTMLElement): HTMLElement | null {
  return container.querySelector(".ProseMirror");
}

/**
 * Waits until the editor is built (it reads the page first), letting real I/O
 * run: a `Response` body is read asynchronously. Up to 5 s of real time.
 */
export async function waitForEditor(container: HTMLElement): Promise<Editor> {
  const deadline = performance.now() + 5_000;
  while (editorElement(container) === null && performance.now() < deadline) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  return editorIn(container);
}

let testUsers = 0;

/**
 * A new signed-in person: every saver kept so far is dropped (`saverRegistry.ts`).
 * Called after each test, so a saver that outlives its editor on purpose
 * (pending, Offline or stopped) does not reach into the next test.
 */
export function nextTestUser(): void {
  testUsers += 1;
  setSessionOwner(`test-user-${testUsers}`);
}

type EditorElement = HTMLElement & { editor?: Editor };

/** The Tiptap editor behind the rendered ProseMirror element. */
export function editorIn(container: HTMLElement): Editor {
  const element: EditorElement | null = container.querySelector(".ProseMirror");
  const editor = element?.editor;
  if (editor === undefined) throw new Error("no editor rendered");
  return editor;
}

export function pressKey(editor: Editor, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Types text the way the browser does: each character through `handleTextInput`, else inserted. */
export function typeText(editor: Editor, text: string): void {
  for (const char of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(char, from, to);
    const handled = view.someProp("handleTextInput", (f) => f(view, from, to, char, insert));
    // A browser inserts nothing into an editor that is not editable.
    if (handled !== true && view.editable) view.dispatch(insert());
  }
}

/** Puts the cursor at the end of the top-level block with this id. */
export function cursorAtEndOf(editor: Editor, id: string): void {
  let target = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.attrs.blockId === id) target = pos + node.nodeSize - 1;
  });
  if (target < 0) throw new Error(`no block ${id}`);
  editor.commands.setTextSelection(target);
}

export function cursorAtStartOf(editor: Editor, id: string): void {
  let target = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.attrs.blockId === id) target = pos + 1;
  });
  if (target < 0) throw new Error(`no block ${id}`);
  editor.commands.setTextSelection(target);
}

/** A paste event with the given clipboard contents, dispatched on the editor. */
export function paste(editor: Editor, data: { text?: string; html?: string; files?: File[] }): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const values: Record<string, string> = { "text/plain": data.text ?? "", "text/html": data.html ?? "" };
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => values[type] ?? "", files: data.files ?? [], types: Object.keys(values), items: [] },
  });
  editor.view.dom.dispatchEvent(event);
}

/** The app's question dialog (T102), or null when no question is shown. */
export function questionDialog(): HTMLElement | null {
  return screen.queryByRole("alertdialog");
}

/** Answers the question shown with the button of this name. */
export function answerWith(name: string): void {
  const dialog = questionDialog();
  if (dialog === null) throw new Error("no question shown");
  act(() => {
    fireEvent.click(within(dialog).getByRole("button", { name }));
  });
}
