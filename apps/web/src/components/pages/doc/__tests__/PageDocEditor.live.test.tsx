/**
 * T039 and the traps of the Phase 7 brief: the page editor in live mode, bound
 * to the provider over a fake socket that answers as contracts/page-room.md says.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { yUndoPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import { LIVE_UPDATE_MAX_BYTES, PAGE_DOCUMENT_BODY_MAX_BYTES } from "@axon/shared-types";
import type { PageBlockDTO, PageDTO } from "@axon/shared-types";
import { FakeSocket, ackAll, ackUpdate, applySent, joinOk, peerArrives, remoteEdit, serverFromDoc, yParagraph } from "./liveHarness";
import { cursorAtEndOf, editorElement, jsonResponse, nextTestUser, pageDTO, paste, renderEditor, row, stubFetch, testClient, typeText, waitForEditor } from "./editorHarness";
import type { Net } from "./editorHarness";
import { setSocketAuthRefused, setSocketConnected } from "../../../../lib/socket-store";
import { sessionOwner, setSessionOwner } from "../../../../lib/session-owner";
import { FORM_DELETED_NOTICE, LIVE_MESSAGES, PageDocEditor, lostTextMessage, noticeMessage, resetMessage, restSaveBytes } from "../PageDocEditor";
import { documentFromRows } from "../saveBody";
import { SaveStatus } from "../SaveStatus";
import { usePageSaveState } from "../pageSaveState";
import { PagePresence } from "../PagePresence";
import type { LivePeer } from "../PageLiveProvider";
import { presenceColor } from "../presenceColor";
import { stubLayout } from "./harness";
import { isToggleOpen, toggleOpenKey } from "../toggleKeymap";

const live: { socket: FakeSocket | null } = { socket: null };
vi.mock("../../../../lib/socket", () => ({ getSocket: () => live.socket }));
vi.mock("../../../../lib/navigate", () => ({ reloadPage: vi.fn(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

const ME = { id: "db-user-1", name: "Amal Saleh", email: "amal@example.com" };

beforeAll(() => {
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

let net: Net;
let socket: FakeSocket;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
  net = stubFetch();
  socket = new FakeSocket();
  live.socket = socket;
  setSocketConnected(true);
  nextTestUser();
});

afterEach(async () => {
  cleanup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  setSocketConnected(false);
  setSocketAuthRefused(false);
  nextTestUser();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function LiveRoute({ page }: { page: PageDTO }) {
  const [state, setState] = usePageSaveState(page.id);
  const [peers, setPeers] = useState<LivePeer[]>([]);
  return (
    <>
      <div data-testid="header">
        {state !== null && <SaveStatus state={state} />}
        <PagePresence peers={peers} />
      </div>
      <PageDocEditor page={page} mode="live" onSaveState={setState} onPeers={setPeers} />
    </>
  );
}

function renderLive(blocks: PageBlockDTO[], opts: { canEdit?: boolean } = {}) {
  const client = testClient();
  client.setQueryData(["me"], ME);
  const page = pageDTO(blocks, { canEdit: opts.canEdit ?? true });
  client.setQueryData(["pages", "detail", page.id], page);
  net.serve(page);
  const result = render(
    <QueryClientProvider client={client}>
      <LiveRoute page={page} />
    </QueryClientProvider>,
  );
  const server = serverFromDoc(documentFromRows(blocks));
  return { ...result, client, page, server };
}

/** The join is answered with the server's document; resolves with the editor bound to it. */
async function joined(container: HTMLElement, server: Y.Doc, opts: { canEdit?: boolean; epoch?: string; on?: FakeSocket } = {}): Promise<Editor> {
  await advance();
  act(() => joinOk(opts.on ?? socket, server, opts));
  return waitForEditor(container);
}

const para = (id: string, text: string, position: number) => row(id, "paragraph", { text }, position);

function header(): string {
  return screen.getByTestId("header").textContent ?? "";
}

describe("PageDocEditor live (T039, T042)", () => {
  it("with the realtime flag off the page is the REST editor: no join, nothing more read, saving through PUT", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
    const { container } = renderLive([para("b1", "hello", 0)]);
    const editor = await waitForEditor(container);
    expect(socket.emitted).toHaveLength(0);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, "!");
    });
    await advance(2_500);
    expect(net.puts()).toHaveLength(1);
    expect(net.calls.filter((call) => call.url.includes("/users/me"))).toHaveLength(0);
    expect(socket.emitted).toHaveLength(0);
  });

  it("joins and shows the server's document; opening sends nothing", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await advance();
    expect(socket.of("page:join")).toHaveLength(1);
    expect(editorElement(container)).toBeNull();
    const editor = await joined(container, server);
    expect(editor.state.doc.textContent).toBe("hello");
    expect(editor.isEditable).toBe(true);
    await advance(5_000);
    expect(socket.of("page:update")).toHaveLength(0);
    expect(net.puts()).toHaveLength(0);
    expect(header()).toContain("Saved");
  });

  it("two people opening the same page send nothing, an empty page, a table and an id-less node included (trap 2)", async () => {
    const blocks = [
      para("b1", "one", 0),
      row("t1", "table", { rows: [["a", "b"], ["c"]] }, 1),
      row("b2", "heading", { text: "Title", level: 2 }, 2),
    ];
    const first = renderLive(blocks);
    await joined(first.container, first.server);
    const secondSocket = new FakeSocket();
    live.socket = secondSocket;
    const second = renderLive(blocks);
    await joined(second.container, first.server, { on: secondSocket });
    await advance(5_000);
    expect(socket.of("page:update")).toHaveLength(0);
    expect(secondSocket.of("page:update")).toHaveLength(0);

    cleanup();
    const emptySocket = new FakeSocket();
    live.socket = emptySocket;
    const empty = renderLive([]);
    await joined(empty.container, empty.server, { on: emptySocket });
    await advance(5_000);
    expect(emptySocket.of("page:update")).toHaveLength(0);

    // A node without an id, as an older client could leave it: the id repair does not run on opening.
    cleanup();
    const idless = serverFromDoc({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "no id" }] }] });
    const idlessSocket = new FakeSocket();
    live.socket = idlessSocket;
    const third = renderLive([]);
    await joined(third.container, idless, { on: idlessSocket });
    await advance(5_000);
    expect(idlessSocket.of("page:update")).toHaveLength(0);
  });

  it("a local edit is sent with the epoch; Saving… then Saved on the acknowledgement", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server, { epoch: "e9" });
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, "!");
    });
    await advance();
    const sent = socket.last("page:update");
    expect(sent.payload["epoch"]).toBe("e9");
    expect(header()).toContain("Saving…");
    applySent(socket, server);
    expect(server.getXmlFragment("default").toString()).toContain("hello!");
    act(() => void ackUpdate(socket, sent));
    await advance();
    expect(header()).toContain("Saved");
    expect(net.puts()).toHaveLength(0);
  });

  it("a remote update changes the content, and is not sent back", async () => {
    const { container, server, page } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() =>
      remoteEdit(socket, server, (fragment) => {
        fragment.insert(0, [yParagraph("b0", "first")]);
        const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText;
        text.insert(5, " there");
      }),
    );
    await advance(1_000);
    expect(editor.state.doc.textContent).toBe("firsthello there");
    expect(socket.of("page:update")).toHaveLength(0);
    expect(page.id).toBe("page-1");
  });

  it("page:access turns editing, the toolbar, the gutter and an open menu off at once (trap 9)", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    expect(container.querySelector('[role="toolbar"]')).not.toBeNull();
    // The slash menu is open.
    act(() => {
      cursorAtEndOf(editor, "b1");
      editor.commands.enter();
      typeText(editor, "/");
    });
    await advance();
    act(() => {
      ackAll(socket, server);
    });
    await advance();
    expect(screen.queryByRole("listbox")).not.toBeNull();
    act(() => socket.serve("page:access", { pageId: "page-1", canEdit: false }));
    // Before any render: the editor itself.
    expect(editor.isEditable).toBe(false);
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
    expect(container.querySelector("[data-block-gutter]")).toBeNull();
    expect(header()).toContain("Read-only");
    act(() => socket.serve("page:access", { pageId: "page-1", canEdit: true }));
    await advance();
    expect(editor.isEditable).toBe(true);
    expect(container.querySelector('[role="toolbar"]')).not.toBeNull();
  });

  it("page:notice shows who changed the block", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await joined(container, server);
    act(() => socket.serve("page:notice", { pageId: "page-1", blockId: "b1", kind: "replaced", actorName: "Badr" }));
    await advance();
    expect(screen.getByText(noticeMessage("Badr"))).toBeTruthy();
    expect(noticeMessage("Badr")).toBe("Badr changed the block you were editing.");
  });

  it("T104: text typed into a block another person deleted, not stored yet, is shown with a notice until dismissed", async () => {
    const { container, server } = renderLive([para("b1", "keep", 0), para("b2", "gone", 1)]);
    const editor = await joined(container, server);
    act(() => cursorAtEndOf(editor, "b2"));
    act(() => typeText(editor, " mine"));
    await advance();
    // Not acknowledged yet: another person deletes the block.
    remoteEdit(socket, server, (fragment) => fragment.delete(1, 1));
    await advance();
    expect(editor.state.doc.textContent).toBe("keep");
    const message = lostTextMessage([" mine"]);
    expect(message).toBe("Someone deleted a block you were typing in, so this was not saved: “mine”");
    expect(screen.getByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(message)).toBeNull();
  });

  it("the messages of a reset and of a new epoch are exact", async () => {
    expect(LIVE_MESSAGES.epoch).toBe("The page was reloaded. Edits you made while disconnected were not saved.");
    expect(LIVE_MESSAGES.restore).toBe("This page was restored to an earlier version.");
    expect(LIVE_MESSAGES.upgrade).toBe("This page was updated from its template.");
    expect(LIVE_MESSAGES.external).toBe("The page was reloaded.");
    expect(LIVE_MESSAGES.reconnecting).toBe("Reconnecting…");
    expect(LIVE_MESSAGES.tooLarge).toBe("This content is too large to add in one go.");
    expect(LIVE_MESSAGES.tooLargeAfter).toBe("This content is too large to add in one go. What you typed after it was not saved either.");

    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await joined(container, server);
    for (const reason of ["restore", "upgrade", "external"] as const) {
      act(() => socket.serve("page:reset", { pageId: "page-1", epoch: `after-${reason}`, reason }));
      await advance();
      const rebuilt = serverFromDoc(documentFromRows([para("b1", `after ${reason}`, 0)]));
      act(() => joinOk(socket, rebuilt, { epoch: `after-${reason}` }));
      const editor = await waitForEditor(container);
      expect(editor.state.doc.textContent).toBe(`after ${reason}`);
      expect(screen.getByText(reason === "restore" ? LIVE_MESSAGES.restore : reason === "upgrade" ? LIVE_MESSAGES.upgrade : LIVE_MESSAGES.external)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await advance();
    }

    // Offline edits, then a re-join under a new epoch: discarded, and said so.
    const editor = await waitForEditor(container);
    act(() => socket.drop());
    await advance();
    expect(screen.getByText(LIVE_MESSAGES.reconnecting)).toBeTruthy();
    expect(header()).toContain("Offline");
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " lost");
    });
    act(() => socket.reconnect());
    await advance();
    const other = serverFromDoc(documentFromRows([para("b1", "other session", 0)]));
    act(() => joinOk(socket, other, { epoch: "e-new" }));
    const after = await waitForEditor(container);
    expect(after.state.doc.textContent).toBe("other session");
    expect(screen.getByText(LIVE_MESSAGES.epoch)).toBeTruthy();
    expect(socket.of("page:update")).toHaveLength(0);
  });

  it("join limit and full: the page opens read-only through REST, with the message", async () => {
    for (const reason of ["limit", "full"] as const) {
      const { container, unmount } = renderLive([para("b1", "hello", 0)]);
      await advance();
      act(() => socket.last("page:join").ack?.({ ok: false, reason }));
      const editor = await waitForEditor(container);
      expect(editor.isEditable).toBe(false);
      expect(screen.getByText(reason === "limit" ? "This tab has too many pages open. Reload to edit." : "Too many people are on this page right now. You can read it; reload to try again.")).toBeTruthy();
      act(() => typeText(editor, "x"));
      await advance(15_000);
      expect(net.puts()).toHaveLength(0);
      unmount();
      socket = new FakeSocket();
      live.socket = socket;
    }
  });

  it("a bare refusal falls back to the REST load without throwing", async () => {
    const { container } = renderLive([para("b1", "hello", 0)]);
    net.serve(pageDTO([para("b1", "hello", 0)], { canEdit: false }));
    await advance();
    act(() => socket.last("page:join").ack?.({ ok: false }));
    const editor = await waitForEditor(container);
    expect(editor.isEditable).toBe(false);
    expect(net.pageReads().length).toBeGreaterThan(0);
  });

  it("page:access with canView false leaves the room and shows the page as not available", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await joined(container, server);
    act(() => socket.serve("page:access", { pageId: "page-1", canEdit: false, canView: false }));
    await advance();
    expect(socket.last("page:leave").payload).toEqual({ pageId: "page-1" });
    expect(editorElement(container)).toBeNull();
    expect(screen.getByText(LIVE_MESSAGES.gone)).toBeTruthy();
  });

  it("presence: up to five avatars and +N; the same person on a second device is a second avatar", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await joined(container, server);
    act(() => {
      peerArrives(socket, { id: "u2", name: "Badr Ali", color: "#000000" });
      peerArrives(socket, { id: "u2", name: "Badr Ali", color: "#000000" });
    });
    await advance();
    expect(screen.getAllByRole("img", { name: "Badr Ali" })).toHaveLength(2);
    // The colour is the one of the person's id, not what their tab sent.
    const probe = document.createElement("span");
    probe.style.backgroundColor = presenceColor("u2");
    expect(screen.getAllByRole("img", { name: "Badr Ali" })[0]?.style.backgroundColor).toBe(probe.style.backgroundColor);
    act(() => {
      for (let i = 3; i <= 7; i++) peerArrives(socket, { id: `u${i}`, name: `Person ${i}`, color: "#2563EB" });
    });
    await advance();
    const list = screen.getByRole("list", { name: "Also on this page" });
    expect(list.querySelectorAll("li")).toHaveLength(6);
    expect(screen.getByRole("img", { name: "2 more people" }).textContent).toBe("+2");
  });
});

describe("traps of the Phase 7 brief", () => {
  it("3: an uneven table that arrives is not repaired here, and nothing is sent", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    // Two people's changes met: a row with a cell less than the others.
    const uneven = serverFromDoc({
      type: "doc",
      content: [
        {
          type: "table",
          attrs: { blockId: "t1" },
          content: [
            { type: "tableRow", content: [cell("a"), cell("b")] },
            { type: "tableRow", content: [cell("c")] },
          ],
        },
      ],
    });
    expect(((uneven.getXmlFragment("default").get(0) as Y.XmlElement).get(1) as Y.XmlElement).length).toBe(1);
    act(() => remoteEdit(socket, server, (fragment) => fragment.insert(1, [(uneven.getXmlFragment("default").get(0) as Y.XmlElement).clone()])));
    await advance(1_000);
    expect(editor.state.doc.childCount).toBe(2);
    expect(socket.of("page:update")).toHaveLength(0);
    // Typing elsewhere sends only the typing: the table goes as it came.
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, "!");
    });
    await advance();
    const probe = new Y.Doc();
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(server));
    applySent(socket, probe);
    const rows = probe.getXmlFragment("default").get(1) as Y.XmlElement;
    expect((rows.get(1) as Y.XmlElement).length).toBe(1);
  });

  it("4: text that arrives is not rewritten here: an address another person typed is not made a link", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => remoteEdit(socket, server, (fragment) => ((fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(5, " see https://example.com ")));
    await advance(1_000);
    expect(editor.state.doc.textContent).toContain("https://example.com");
    expect(JSON.stringify(editor.getJSON())).not.toContain('"link"');
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, "!");
    });
    await advance();
    const probe = new Y.Doc();
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(server));
    applySent(socket, probe);
    expect(JSON.stringify(probe.getXmlFragment("default").toJSON())).not.toContain("link");
  });

  it("5: undo undoes this person's own changes, a mark is its own step, another person's work is never undone", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " world");
    });
    await advance();
    // A mark right after typing is its own undo step.
    act(() => {
      const end = editor.state.doc.child(0).nodeSize - 1;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end - 5, end)));
    });
    fireEvent.mouseDown(screen.getByRole("button", { name: "Bold" }));
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    await advance();
    expect(JSON.stringify(editor.getJSON())).toContain("bold");
    // Another person adds a block meanwhile.
    act(() => {
      ackAll(socket, server);
    });
    await advance();
    act(() => {
      ackAll(socket, server);
    });
    act(() => remoteEdit(socket, server, (fragment) => fragment.insert(fragment.length, [yParagraph("b9", "theirs")])));
    await advance(1_000);
    expect(editor.state.doc.textContent).toContain("theirs");
    act(() => {
      editor.commands.undo();
    });
    await advance();
    expect(JSON.stringify(editor.getJSON())).not.toContain("bold");
    expect(editor.state.doc.textContent).toContain("hello world");
    act(() => {
      editor.commands.undo();
    });
    await advance();
    expect(editor.state.doc.textContent).not.toContain("world");
    expect(editor.state.doc.textContent).toContain("theirs");
    const manager: unknown = yUndoPluginKey.getState(editor.state)?.undoManager;
    expect(manager).toBeInstanceOf(Y.UndoManager);
  });

  it("6: an open toggle stays open when another person changes the page", async () => {
    const toggle = row("tg", "toggle", { summary: "More", children: [{ type: "paragraph", text: "inside" }] }, 1);
    const { container, server } = renderLive([para("b1", "hello", 0), toggle]);
    const editor = await joined(container, server);
    const posOf = () => {
      let at = -1;
      editor.state.doc.forEach((node, pos) => {
        if (node.attrs.blockId === "tg") at = pos;
      });
      return at;
    };
    act(() => editor.view.dispatch(editor.state.tr.setMeta(toggleOpenKey, { pos: posOf(), open: true })));
    expect(isToggleOpen(editor.state, posOf())).toBe(true);
    act(() => remoteEdit(socket, server, (fragment) => fragment.insert(0, [yParagraph("b0", "above")])));
    await advance(1_000);
    expect(editor.state.doc.textContent).toContain("above");
    expect(isToggleOpen(editor.state, posOf())).toBe(true);
  });

  it("6: the slash menu inserts into the block it was opened in, after another person put a block above", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      editor.commands.enter();
      typeText(editor, "/");
    });
    await advance();
    act(() => {
      ackAll(socket, server);
    });
    act(() => remoteEdit(socket, server, (fragment) => fragment.insert(0, [yParagraph("b0", "above")])));
    await advance(1_000);
    expect(screen.queryByRole("listbox")).not.toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Heading" }));
    await advance();
    const types: string[] = [];
    editor.state.doc.forEach((node) => types.push(node.type.name));
    expect(types).toEqual(["paragraph", "paragraph", "heading"]);
    expect(editor.state.doc.child(0).textContent).toBe("above");
    expect(editor.state.doc.child(1).textContent).toBe("hello");
  });

  it("C2: a whiteboard is asked for at once, without waiting for this person's typing to be acknowledged", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " typed");
      editor.commands.enter();
      typeText(editor, "/");
    });
    await advance();
    expect(header()).toContain("Saving");
    fireEvent.click(screen.getByRole("option", { name: "Whiteboard" }));
    await advance(100);
    const posts = net.calls.filter((call) => call.method === "POST" && call.url.includes("/pages/page-1/whiteboards"));
    expect(posts).toHaveLength(1);
    expect(header()).toContain("Saving");
  });

  it("C2: a reset that discards this person's unacknowledged typing says so; one that discards nothing does not", async () => {
    expect(LIVE_MESSAGES.externalLost).toBe("The page was reloaded. Some of what you just typed was not saved.");
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " unsent");
    });
    await advance();
    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-1", reason: "external" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-1" }));
    await waitForEditor(container);
    expect(screen.getByText(LIVE_MESSAGES.externalLost)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await advance();

    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-2", reason: "external" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-2" }));
    await waitForEditor(container);
    expect(screen.getByText(LIVE_MESSAGES.external)).toBeTruthy();
    expect(screen.queryByText(LIVE_MESSAGES.externalLost)).toBeNull();
  });

  it("R1: a reset that dropped changes no row held says where they went, and still says this person's unsent typing was lost", async () => {
    expect(LIVE_MESSAGES.externalKept).toBe("The page was reloaded. Recent changes are in the page's version history.");
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    // Nothing of this tab outstanding: the kept message alone.
    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-1", reason: "external", dropped: "version" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-1" }));
    await waitForEditor(container);
    expect(screen.getByText(LIVE_MESSAGES.externalKept)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await advance();

    // This tab had unsent typing too: both.
    const again = await waitForEditor(container);
    act(() => {
      cursorAtEndOf(again, "b1");
      typeText(again, " unsent");
    });
    await advance();
    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-2", reason: "external", dropped: "partial" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-2" }));
    await waitForEditor(container);
    expect(screen.getByText(`${LIVE_MESSAGES.externalPartlyKept} Some of what you just typed was not saved.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await advance();

    // Nothing could be kept: the existing "not saved" message.
    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-3", reason: "external", dropped: "lost" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-3" }));
    await waitForEditor(container);
    expect(screen.getByText(LIVE_MESSAGES.externalLost)).toBeTruthy();
    expect(editor).toBeTruthy();
  });

  it("M5: a restore or an upgrade that kept unprojected changes as a version says so too", async () => {
    expect(resetMessage({ resetReason: "restore", resetDropped: "version" })).toBe(
      "This page was restored to an earlier version. Recent changes are in the page's version history.",
    );
    expect(resetMessage({ resetReason: "upgrade", resetDropped: "partial" })).toBe(
      "This page was updated from its template. Recent changes are in the page's version history, except some that could not be kept.",
    );
    expect(resetMessage({ resetReason: "restore" })).toBe(LIVE_MESSAGES.restore);
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    await joined(container, server);
    act(() => socket.serve("page:reset", { pageId: "page-1", epoch: "after-r", reason: "restore", dropped: "version" }));
    await advance();
    act(() => joinOk(socket, serverFromDoc(documentFromRows([para("b1", "hello", 0)])), { epoch: "after-r" }));
    await waitForEditor(container);
    expect(screen.getByText(`${LIVE_MESSAGES.restore} Recent changes are in the page's version history.`)).toBeTruthy();
  });

  it("1: a REST save still on its way keeps the page off live until it is stored; then nothing is PUT", async () => {
    // The page was edited in REST mode (the flag off) and left while its save is on its way.
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
    let answer: (response: Response) => void = () => undefined;
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const rest = renderEditor([para("b1", "hello", 0)]);
    const restEditor = await waitForEditor(rest.container);
    act(() => {
      cursorAtEndOf(restEditor, "b1");
      typeText(restEditor, " typed before");
    });
    await advance(2_500);
    expect(net.puts()).toHaveLength(1);
    rest.unmount();

    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
    const { container } = renderLive([para("b1", "hello", 0)]);
    await advance(1_000);
    expect(socket.of("page:join")).toHaveLength(0);
    // As in REST mode: the page waits for the earlier save, which the header shows.
    expect(header()).toContain("Saving…");

    act(() => answer(jsonResponse(200, { success: true, data: { version: 8 } })));
    await advance(10);
    expect(socket.of("page:join")).toHaveLength(1);
    const server = serverFromDoc(documentFromRows([para("b1", "hello typed before", 0)]));
    act(() => joinOk(socket, server));
    await advance();
    const liveEditor = await waitForEditor(container);
    act(() => {
      cursorAtEndOf(liveEditor, "b1");
      typeText(liveEditor, "!");
    });
    await advance(15_000);
    expect(net.puts()).toHaveLength(1);
    expect(socket.of("page:update")).toHaveLength(1);
  });

  /** Fix round 1, C3: M is offline typing in block 2 while the owner edits block 1, is acknowledged and leaves. */
  async function offlineTyping() {
    const rendered = renderLive([para("b1", "owner text", 0), para("b2", "two", 1)]);
    const editor = await joined(rendered.container, rendered.server);
    act(() => socket.drop());
    act(() => {
      cursorAtEndOf(editor, "b2");
      typeText(editor, " TYPED-BY-M");
    });
    return { ...rendered, editor };
  }

  /** The socket is gone for good (another workspace, signed out of realtime). */
  async function socketGone(): Promise<void> {
    live.socket = null;
    act(() => setSocketConnected(false));
    await advance();
  }

  function beforeUnloadAsks(): boolean {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("batch A fix round 1: offline typing, then nobody signed in: the text stays, nothing is sent, and the same person back stores it", async () => {
    const person = sessionOwner();
    const { container } = await offlineTyping();
    act(() => setSessionOwner(null));
    await advance(1_000);
    const held = await waitForEditor(container);
    expect(held.state.doc.textContent).toContain("two TYPED-BY-M");
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(beforeUnloadAsks()).toBe(true);
    act(() => setSessionOwner(typeof person === "string" ? person : null));
    await advance(20_000);
    const body = JSON.stringify(net.puts()[0]?.body);
    expect(body).toContain("two TYPED-BY-M");
    expect(body).toContain("owner text");
    expect(header()).toContain("Saved");
  });

  it("batch A fix round 1: offline typing, nobody signed in, then another person: the text is dropped and never sent", async () => {
    await offlineTyping();
    act(() => setSessionOwner(null));
    await advance(1_000);
    act(() => setSessionOwner("someone-else"));
    await advance(20_000);
    expect(net.puts()).toHaveLength(0);
    expect(socket.of("page:update")).toHaveLength(0);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("C3: time alone never ends live while changes are not acknowledged: Offline, the text on screen, leaving asks", async () => {
    const { container, page } = await offlineTyping();
    // The owner's edit is stored and they left.
    net.serve(pageDTO([para("b1", "owner FIXED", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion + 1 }));
    await advance(37_000);
    expect(net.puts()).toHaveLength(0);
    expect(net.pageReads()).toHaveLength(0);
    expect(header()).toContain("Offline");
    expect(screen.getByText(LIVE_MESSAGES.reconnecting)).toBeTruthy();
    expect((await waitForEditor(container)).state.doc.textContent).toContain("two TYPED-BY-M");
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("C3: the socket gone for good carries only the blocks changed here onto a read made now: the owner's text stays", async () => {
    const { container, page } = await offlineTyping();
    await advance(37_000);
    net.serve(pageDTO([para("b1", "owner FIXED", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion + 1 }));
    await socketGone();
    const rest = await waitForEditor(container);
    expect(rest.state.doc.textContent).toBe("owner FIXEDtwo TYPED-BY-M");
    await advance(2_500);
    const put = net.puts()[0];
    expect(put).toBeDefined();
    const body = JSON.stringify(put?.body);
    expect(body).toContain("owner FIXED");
    expect(body).toContain("two TYPED-BY-M");
    expect(body).toContain(`"baseVersion":${page.contentVersion + 1}`);
  });

  it("C3: when the server also changed a block changed here, nothing is sent; the conflict message, the text kept, leaving asks", async () => {
    const { container, page } = await offlineTyping();
    net.serve(pageDTO([para("b1", "owner text", 0), para("b2", "two, edited by the owner", 1)], { contentVersion: page.contentVersion + 1 }));
    await socketGone();
    const rest = await waitForEditor(container);
    expect(rest.state.doc.textContent).toContain("two TYPED-BY-M");
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeTruthy();
    expect(rest.isEditable).toBe(false);
    expect(beforeUnloadAsks()).toBe(true);
  });

  const versionConflict = { status: 409, body: { success: false, error: { code: "PAGE_VERSION_CONFLICT", message: "The page changed" } } };

  it("I-B: the hand-over's save meets a newer version: it reads again, carries again and stores both texts", async () => {
    const { container, page } = await offlineTyping();
    // The read lags the live document: the owner's change is not in the rows yet.
    net.serve(pageDTO([para("b1", "owner text", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion }));
    net.reply(versionConflict);
    await socketGone();
    await waitForEditor(container);
    // The save went out and met the projection's version; the rows now hold the owner's change.
    net.serve(pageDTO([para("b1", "owner FIXED", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion + 1 }));
    await advance(2_500);
    expect(net.puts()).toHaveLength(1);
    await advance(20_000);
    const puts = net.puts();
    expect(puts).toHaveLength(2);
    const body = JSON.stringify(puts[1]?.body);
    expect(body).toContain("owner FIXED");
    expect(body).toContain("two TYPED-BY-M");
    expect(body).toContain(`"baseVersion":${page.contentVersion + 1}`);
    const rest = await waitForEditor(container);
    expect(rest.state.doc.textContent).toBe("owner FIXEDtwo TYPED-BY-M");
    expect(header()).toContain("Saved");
  });

  it("I-B: when the read made after the conflict shows the same block changed, nothing more is sent: the conflict message", async () => {
    const { container, page } = await offlineTyping();
    net.serve(pageDTO([para("b1", "owner text", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion }));
    net.reply(versionConflict);
    await socketGone();
    await waitForEditor(container);
    net.serve(pageDTO([para("b1", "owner text", 0), para("b2", "two, edited by the owner", 1)], { contentVersion: page.contentVersion + 1 }));
    await advance(25_000);
    expect(net.puts()).toHaveLength(1);
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeTruthy();
    expect((await waitForEditor(container)).state.doc.textContent).toContain("two TYPED-BY-M");
    expect(beforeUnloadAsks()).toBe(true);
  });

  it("I-B: a version that keeps moving is read again a few times only, then the conflict message", async () => {
    const { container, page } = await offlineTyping();
    net.serve(pageDTO([para("b1", "owner text", 0), para("b2", "two", 1)], { contentVersion: page.contentVersion }));
    net.reply(versionConflict, versionConflict, versionConflict, versionConflict, versionConflict, versionConflict, versionConflict);
    await socketGone();
    await waitForEditor(container);
    await advance(60_000);
    const sent = net.puts().length;
    expect(sent).toBeGreaterThan(2);
    expect(sent).toBeLessThan(7);
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeTruthy();
    expect((await waitForEditor(container)).state.doc.textContent).toContain("two TYPED-BY-M");
  });

  it("C3: with someone still live, the reconnect merges what was typed offline; nothing goes through REST", async () => {
    const { server, editor } = await offlineTyping();
    // The owner is still on the page and edits block 1 meanwhile.
    remoteEdit(socket, server, (fragment) => {
      const b1 = fragment.get(0) as Y.XmlElement;
      const text = b1.get(0) as Y.XmlText;
      text.insert(text.length, " FIXED");
    });
    await advance(37_000);
    act(() => socket.reconnect());
    act(() => joinOk(socket, server));
    await advance();
    expect(socket.of("page:update").length).toBeGreaterThan(0);
    act(() => {
      ackAll(socket, server);
    });
    await advance();
    expect(net.puts()).toHaveLength(0);
    expect(editor.state.doc.textContent).toBe("owner text FIXEDtwo TYPED-BY-M");
    expect(server.getXmlFragment("default").toString()).toContain("owner text FIXED");
    expect(server.getXmlFragment("default").toString()).toContain("two TYPED-BY-M");
  });

  it("8: an island another person added is read from its route only after the projection stored it", async () => {
    const { container, server, page } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    const embedRow = row("e1", "embed", {}, 1, { props: { sourceType: "base_table", sourceId: "t1" } });
    const withEmbed = serverFromDoc(documentFromRows([para("b1", "hello", 0), embedRow]));
    // Another person added the embed; the rows do not have it yet.
    act(() =>
      remoteEdit(socket, server, (fragment) => {
        const theirs = withEmbed.getXmlFragment("default").get(1) as Y.XmlElement;
        fragment.insert(1, [theirs.clone()]);
      }),
    );
    await advance(1_000);
    expect(editor.state.doc.childCount).toBe(2);
    const embedReads = () => net.calls.filter((call) => call.url.includes("/embeds/e1/data"));
    // The embed's component is loaded (it says it is not stored yet), and it reads nothing.
    await until(() => container.querySelector("[data-island-loading]") === null);
    await until(() => false, 200);
    expect(embedReads()).toHaveLength(0);
    net.serve({ ...page, contentVersion: 8, blocks: [para("b1", "hello", 0), embedRow] });
    const reads = net.pageReads().length;
    act(() => socket.serve("page:updated", { pageId: "page-1" }));
    await advance(10);
    await advance(10);
    expect(net.pageReads().length).toBe(reads + 1);
    await until(() => embedReads().length > 0);
    expect(embedReads().length).toBeGreaterThan(0);
    // Nothing is read while every island is stored.
    act(() => socket.serve("page:updated", { pageId: "page-1" }));
    await advance(10);
    expect(net.pageReads().length).toBe(reads + 1);
  });
});

/** Lets real I/O and the fake timers run until `done` holds, up to `ms` of real time. */
async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const deadline = performance.now() + ms;
  while (!done() && performance.now() < deadline) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

function cell(text: string) {
  return { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

describe("T101 — the live connection refused for an ended sign-in", () => {
  const ENDED = "Your session has ended. Sign in to keep editing.";

  it("says the session ended instead of Reconnecting…, keeps the text on the screen and does not go to REST by time", async () => {
    const rendered = renderLive([para("b1", "owner text", 0)]);
    const editor = await joined(rendered.container, rendered.server);
    act(() => socket.drop());
    act(() => setSocketAuthRefused(true));
    await advance();
    expect(screen.getByText(ENDED)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("target")).toBe("_blank");
    expect(screen.queryByText(LIVE_MESSAGES.reconnecting)).toBeNull();
    expect(header()).toContain("Session ended");
    expect(header()).not.toContain("Offline");
    // Nothing unacknowledged: an ordinary disconnect would go to REST after 30 s; an ended sign-in stays.
    await advance(65_000);
    expect(net.pageReads()).toHaveLength(0);
    expect((await waitForEditor(rendered.container)).state.doc.textContent).toContain("owner text");
    expect(editor.isDestroyed).toBe(false);
    act(() => setSocketAuthRefused(false));
    await advance();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.getByText(LIVE_MESSAGES.reconnecting)).toBeTruthy();
  });

  it("typing while the sign-in is refused is kept and leaving asks", async () => {
    const rendered = renderLive([para("b1", "owner text", 0)]);
    const editor = await joined(rendered.container, rendered.server);
    act(() => socket.drop());
    act(() => setSocketAuthRefused(true));
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " MORE");
    });
    await advance(65_000);
    expect(header()).toContain("Session ended");
    expect(editor.state.doc.textContent).toContain("owner text MORE");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("T102 — a form deleted from the keyboard on a live page", () => {
  beforeAll(() => stubLayout());

  it("no question, a notice with Undo; Undo (this person's undo of the shared document) brings it back with its id", async () => {
    const form = row("f1", "form", {}, 1, { props: { title: "Survey", fields: [], submitLabel: "Send" } });
    const rendered = renderLive([para("b1", "before", 0), form, para("b2", "after", 2)]);
    const editor = await joined(rendered.container, rendered.server);
    let at = -1;
    editor.state.doc.forEach((node, pos) => {
      if (node.attrs.blockId === "f1") at = pos;
    });
    act(() => {
      editor.view.focus();
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
    });
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    });
    await advance();
    const ids = () => {
      const out: unknown[] = [];
      editor.state.doc.forEach((node) => out.push(node.attrs.blockId));
      return out;
    };
    expect(ids()).toEqual(["b1", "b2"]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(FORM_DELETED_NOTICE)).toBeTruthy();
    // Another person's change does not end the notice.
    act(() => remoteEdit(socket, rendered.server, (fragment) => fragment.insert(0, [yParagraph("b0", "theirs")])));
    await advance();
    expect(screen.getByText(FORM_DELETED_NOTICE)).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo deleting the form" }));
    });
    await advance();
    expect(ids()).toEqual(["b0", "b1", "f1", "b2"]);
    expect(screen.queryByText(FORM_DELETED_NOTICE)).toBeNull();
  });

  it("the deletion is an undo step of its own: typing just before it (no time between) stays when Undo brings the form back", async () => {
    const form = row("f1", "form", {}, 1, { props: { title: "Survey", fields: [], submitLabel: "Send" } });
    const rendered = renderLive([para("b1", "before", 0), form, para("b2", "after", 2)]);
    const editor = await joined(rendered.container, rendered.server);
    act(() => {
      editor.view.focus();
      cursorAtEndOf(editor, "b1");
      typeText(editor, " TYPED");
    });
    // No time passes: the typing and the deletion fall in the undo manager's capture window.
    let at = -1;
    editor.state.doc.forEach((node, pos) => {
      if (node.attrs.blockId === "f1") at = pos;
    });
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
    });
    act(() => {
      editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    });
    expect(screen.getByText(FORM_DELETED_NOTICE)).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo deleting the form" }));
    });
    await advance();
    const ids: unknown[] = [];
    editor.state.doc.forEach((node) => ids.push(node.attrs.blockId));
    expect(ids).toEqual(["b1", "f1", "b2"]);
    expect(editor.state.doc.textContent).toContain("before TYPED");
  });
});

describe("T084 item 1: a paste too large to store, live and REST", () => {
  /** Plain text of `lines` lines like the walk's (about 85 characters each). */
  function linesOf(lines: number): string {
    return Array.from({ length: lines }, (_, i) => `Line ${i}: the incident timeline as it was written down, one entry per line.`).join("\n");
  }

  it("live: the 5,000-line paste is accepted, every send under the room's limit", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      editor.view.pasteText(linesOf(5_000));
    });
    await advance();
    act(() => ackAll(socket, server));
    for (const sent of socket.of("page:update")) expect((sent.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(LIVE_UPDATE_MAX_BYTES);
    expect(server.getXmlFragment("default").toString()).toContain("Line 4999:");
    expect(screen.queryByText(LIVE_MESSAGES.tooLarge)).toBeNull();
    expect(header()).toContain("Saved");
  }, 30_000);

  it("live: a 1.2 MB paste (the walk's, in 1,400 longer lines here) is never sent; the person is told; typing after it is saved", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    const long = Array.from({ length: 1_400 }, (_, i) => `Line ${i}: ${"the incident timeline as it was written down, one entry per line. ".repeat(13)}`).join("\n");
    expect(long.length).toBeGreaterThan(1_200_000);
    act(() => {
      cursorAtEndOf(editor, "b1");
      editor.view.pasteText(long);
    });
    await advance();
    expect(screen.getByText(LIVE_MESSAGES.tooLarge)).toBeTruthy();
    expect(editor.state.doc.textContent).not.toContain("Line 1399:");
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " typed after");
    });
    await advance();
    act(() => ackAll(socket, server));
    for (const sent of socket.of("page:update")) expect((sent.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(LIVE_UPDATE_MAX_BYTES);
    const stored = server.getXmlFragment("default").toString();
    expect(stored).toContain("hello typed after");
    expect(stored).not.toContain("Line 1399:");
    expect(header()).toContain("Saved");
  }, 30_000);

  it("round 4: a paste whose text alone is over the limit never reaches the page or the shared document; a selection it was pasted over stays", async () => {
    const { container, server } = renderLive([para("b1", "keep this selected text", 0), para("b2", "second", 1)]);
    const editor = await joined(container, server);
    // The size of the editor's document, and of the shared one, whenever either could have changed.
    const before = editor.state.doc.content.size;
    const sizes = new Set<number>([before]);
    editor.on("transaction", () => sizes.add(editor.state.doc.content.size));
    let sharedChanges = 0;
    const shared = (await import("y-prosemirror")).ySyncPluginKey.getState(editor.state) as { doc: Y.Doc };
    shared.doc.on("update", () => (sharedChanges += 1));
    const big = Array.from({ length: 14_000 }, (_, i) => `Line ${i + 1} of the very large pasted document, an ordinary sentence of plain text here.`).join("\n");
    act(() => {
      // Over a selection: taken back afterwards, this is the case that reads the page again and loses what is typed next.
      editor.commands.setTextSelection({ from: 6, to: 19 });
      paste(editor, { text: big });
    });
    await advance();
    expect(screen.getByText(LIVE_MESSAGES.tooLarge)).toBeTruthy();
    // Nothing was put into the editor (not even for a moment), nothing is queued, and the selected text is there.
    expect([...sizes]).toEqual([before]);
    expect(sharedChanges).toBe(0);
    expect(socket.of("page:update")).toHaveLength(0);
    expect(socket.of("page:join")).toHaveLength(1);
    const texts: string[] = [];
    editor.state.doc.forEach((node) => texts.push(node.textContent));
    expect(texts).toEqual(["keep this selected text", "second"]);
    expect(header()).toContain("Saved");
    // The person goes on typing over the selection they had.
    act(() => typeText(editor, "X"));
    await advance();
    act(() => ackAll(socket, server));
    expect(server.getXmlFragment("default").toString()).toContain("keep X text");
    // The message can be dismissed as before.
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await advance();
    expect(screen.queryByText(LIVE_MESSAGES.tooLarge)).toBeNull();
  }, 30_000);

  /** Ends the join of the provider's re-read (after a take-back that reads the page again) with the server's state. */
  async function rejoined(container: HTMLElement, server: Y.Doc): Promise<Editor> {
    await advance();
    act(() => joinOk(socket, server));
    await advance();
    return waitForEditor(container);
  }

  it("review round 1, finding 4: after a paste is taken back the next keys go where the paste began, not into the next block", async () => {
    const { container, server } = renderLive([para("b1", "first", 0), para("b2", "second", 1)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " typed");
    });
    act(() => {
      editor.view.pasteText(Array.from({ length: 9_000 }, (_, i) => `سطر ${i} نص عربي طويل يُلصق في الصفحة مرة واحدة`).join("\n"));
    });
    await advance();
    expect(screen.getByText(LIVE_MESSAGES.tooLarge)).toBeTruthy();
    // No caret placed again: the person just goes on typing.
    act(() => typeText(editor, " next"));
    await advance();
    act(() => ackAll(socket, server));
    const stored = server.getXmlFragment("default").toString();
    expect(stored).toContain("first typed next");
    expect(stored).toContain(">second<");
  }, 30_000);

  it("review round 1, finding 1: a too-large multi-line paste inside stored AAA|BBB keeps BBB", async () => {
    const { container, server } = renderLive([para("b1", "AAABBB", 0)]);
    const editor = await joined(container, server);
    act(() => {
      editor.commands.setTextSelection(4);
      editor.view.pasteText(Array.from({ length: 40 }, (_, i) => `line ${i} ${"m".repeat(30_000)}`).join("\n\n"));
    });
    await advance();
    act(() => ackAll(socket, server));
    expect(server.getXmlFragment("default").toString()).toContain("AAABBB");
    const again = await rejoined(container, server);
    expect(again.state.doc.textContent).toBe("AAABBB");
    expect(screen.getByText(LIVE_MESSAGES.tooLarge)).toBeTruthy();
  }, 30_000);

  it("review round 1, finding 1: select all and paste a large text over a stored large page keeps the page", async () => {
    const stored = "k".repeat(900_000);
    const { container, server } = renderLive([para("b1", stored, 0)]);
    const editor = await joined(container, server);
    act(() => {
      editor.commands.selectAll();
      editor.view.pasteText("p".repeat(1_200_000));
    });
    await advance();
    act(() => ackAll(socket, server));
    expect(server.getXmlFragment("default").toString()).toContain("k".repeat(1_000));
    const again = await rejoined(container, server);
    expect(again.state.doc.textContent).toBe(stored);
  }, 60_000);

  it("review round 1, finding 1: turning a stored 1.2 MB block into a heading keeps its text", async () => {
    const stored = "h".repeat(1_200_000);
    const { container, server } = renderLive([para("b1", stored, 0)]);
    const editor = await joined(container, server);
    act(() => {
      editor.commands.selectAll();
      editor.commands.setNode("heading", { level: 2 });
    });
    await advance();
    act(() => ackAll(socket, server));
    expect(server.getXmlFragment("default").toString()).toContain("h".repeat(1_000));
    const again = await rejoined(container, server);
    expect(again.state.doc.textContent).toBe(stored);
  }, 60_000);

  describe("REST", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
    });

    /** A paste that brings the page's save to `bytes` bytes, about. */
    function pasteToSize(editor: Editor, bytes: number): void {
      const now = restSaveBytes(editor.state.doc) ?? 0;
      act(() => {
        cursorAtEndOf(editor, "b1");
        editor.view.pasteText("z".repeat(Math.max(1, bytes - now)));
      });
    }

    // The refusal first: the save of the next test is 5 MB, which the page of a later test would wait behind.
    it("a paste that would take the page's save over the limit is refused and told; typing after it is saved", async () => {
      const { container } = renderLive([para("b1", "hello", 0)]);
      const editor = await waitForEditor(container);
      pasteToSize(editor, PAGE_DOCUMENT_BODY_MAX_BYTES + 1_024);
      expect(editor.state.doc.textContent).toBe("hello");
      expect(screen.getByText(LIVE_MESSAGES.tooLarge)).toBeTruthy();
      act(() => {
        cursorAtEndOf(editor, "b1");
        typeText(editor, " after");
      });
      await advance(2_500);
      expect(net.puts()).toHaveLength(1);
      expect(JSON.stringify(net.puts()[0]!.body)).toContain("hello after");
    }, 30_000);
    it("a paste that keeps the page's save just under the API's limit is saved", async () => {
      const { container } = renderLive([para("b1", "hello", 0)]);
      const editor = await waitForEditor(container);
      pasteToSize(editor, PAGE_DOCUMENT_BODY_MAX_BYTES - 64 * 1024);
      expect(editor.state.doc.textContent.length).toBeGreaterThan(4_000_000);
      await advance(2_500);
      expect(net.puts()).toHaveLength(1);
      expect(new TextEncoder().encode(JSON.stringify(net.puts()[0]!.body)).length).toBeLessThanOrEqual(PAGE_DOCUMENT_BODY_MAX_BYTES);
      expect(screen.queryByText(LIVE_MESSAGES.tooLarge)).toBeNull();
    }, 30_000);

  });
});

describe("T084 round 4: the API restarts with the page open", () => {
  function beforeUnloadAsks(): boolean {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("connected to a server that is stopping (retry) or not answering, the header says Offline with Reconnecting…, the same editor keeps the typing, leaving asks, and the next server stores it", async () => {
    const { container, server } = renderLive([para("b1", "hello", 0)]);
    const editor = await joined(container, server);
    expect(header()).toContain("Saved");
    act(() => socket.drop());
    await advance();
    // The tab reaches the process that is stopping: connected, and its join is not answered.
    act(() => socket.reconnect());
    await advance();
    expect(header()).toContain("Offline");
    expect(header()).not.toContain("Saved");
    expect(screen.getByText(LIVE_MESSAGES.reconnecting)).toBeTruthy();
    // It answers retry.
    act(() => socket.last("page:join").ack?.({ ok: false, retry: true }));
    await advance();
    expect(header()).toContain("Offline");
    expect(screen.getByText(LIVE_MESSAGES.reconnecting)).toBeTruthy();
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " typed during the restart");
    });
    await advance();
    expect(header()).toContain("Offline");
    expect(header()).not.toContain("Saved");
    expect(beforeUnloadAsks()).toBe(true);
    expect(socket.of("page:update")).toHaveLength(0);
    // The process goes; the next one answers the join. The editor is the one the person was typing in.
    act(() => socket.drop());
    act(() => socket.reconnect());
    await advance();
    act(() => joinOk(socket, server));
    await advance();
    expect(await waitForEditor(container)).toBe(editor);
    expect(ackAll(socket, server)).toBeGreaterThan(0);
    await advance();
    expect(server.getXmlFragment("default").toString()).toContain("hello typed during the restart");
    expect(header()).toContain("Saved");
    expect(screen.queryByText(LIVE_MESSAGES.reconnecting)).toBeNull();
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(beforeUnloadAsks()).toBe(false);
  });

  it("the page's editor taken off the screen with unsent text and put back is the same document: the text is there, Offline, and is sent once", async () => {
    const blocks = [para("b1", "hello", 0)];
    const first = renderLive(blocks);
    const editor = await joined(first.container, first.server);
    act(() => socket.drop());
    await advance();
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " unsent words");
    });
    await advance();
    // The route stops showing the editor (as it did when its read failed) and shows it again.
    first.unmount();
    await advance();
    expect(beforeUnloadAsks()).toBe(true);
    const second = render(
      <QueryClientProvider client={first.client}>
        <LiveRoute page={first.page} />
      </QueryClientProvider>,
    );
    await advance();
    const again = await waitForEditor(second.container);
    expect(again.state.doc.textContent).toBe("hello unsent words");
    expect(header()).toContain("Offline");
    act(() => socket.reconnect());
    await advance();
    act(() => joinOk(socket, first.server));
    await advance();
    expect(ackAll(socket, first.server)).toBeGreaterThan(0);
    await advance();
    expect(first.server.getXmlFragment("default").toString()).toContain("hello unsent words");
    expect((await waitForEditor(second.container)).state.doc.textContent).toBe("hello unsent words");
    expect(header()).toContain("Saved");
    // One provider all along: one join at the start, one after the reconnect, and the room never left.
    expect(socket.of("page:join")).toHaveLength(2);
    expect(socket.of("page:leave")).toHaveLength(0);
  });

  it("review round 1, I2: the person's name changing while text is unsent keeps the editor, its notices and its lost-text report", async () => {
    const { container, server, client } = renderLive([para("b1", "hello", 0), para("b2", "two", 1)]);
    const editor = await joined(container, server);
    act(() => {
      cursorAtEndOf(editor, "b1");
      typeText(editor, " unsent");
    });
    await advance();
    // The same person under another name: the hook lets its provider go and takes the same one up again in one pass.
    act(() => client.setQueryData(["me"], { ...ME, name: "Renamed" }));
    await advance();
    expect(await waitForEditor(container)).toBe(editor);
    expect(socket.of("page:join")).toHaveLength(1);
    expect(socket.of("page:leave")).toHaveLength(0);
    act(() => socket.serve("page:notice", { pageId: "page-1", blockId: "b1", kind: "replaced", actorName: "A tool" }));
    await advance();
    expect(screen.getByText(noticeMessage("A tool"))).toBeTruthy();
    // Someone else deletes the block the unsent words are in: the person is told which words were not saved.
    act(() =>
      remoteEdit(socket, server, (fragment) => {
        fragment.delete(0, 1);
      }),
    );
    await advance();
    expect(screen.getByText(lostTextMessage([" unsent"]))).toBeTruthy();
  });
});
