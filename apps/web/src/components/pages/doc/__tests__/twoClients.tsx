/**
 * Two people on one live page in one test: each a real editor bound through the
 * real y-prosemirror binding to a real `PageLiveProvider`, over a fake socket.
 * The "server" is a Y.Doc; the test decides when each person's updates reach
 * it and the other person, so both orders of delivery can be played
 * (spec 079, Phase 7 fix round 1, C1).
 */
import { act, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import * as Y from "yjs";
import { docToYDoc, pageDocSchema, yDocToDoc } from "@axon/page-doc";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { PageLiveProvider } from "../PageLiveProvider";
import { webPageDocExtensions } from "../extensions";
import { liveExtensions } from "../liveEditor";
import { LiveUndoSteps } from "../docHistory";
import { RemoteTransactionGuard } from "../remoteOrigin";
import { blockDrop } from "../blockDrop";
import { blockIdPlugin } from "../blockIdPlugin";
import { SavedIslands } from "../savedIslands";
import { FakeSocket, ackUpdate, joinAck } from "./liveHarness";

export const PAGE = "page-1";

function LiveEditor({ provider, onEditor }: { provider: PageLiveProvider; onEditor: (editor: Editor) => void }) {
  const [saved] = useState(() => new SavedIslands({ type: "doc", content: [] }));
  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: true,
      extensions: [
        ...webPageDocExtensions({ pageId: PAGE, workspaceId: "ws-1", editable: true, saved }),
        ...liveExtensions(provider),
        LiveUndoSteps,
        RemoteTransactionGuard,
        blockDrop,
        blockIdPlugin,
      ],
    },
    [],
  );
  useEffect(() => {
    if (editor !== null) onEditor(editor);
  }, [editor, onEditor]);
  return <EditorContent editor={editor} />;
}

export type Person = {
  name: string;
  socket: FakeSocket;
  provider: PageLiveProvider;
  editor: Editor;
  /** Updates of this person the server has taken. */
  delivered: number;
};

export type Room = {
  server: Y.Doc;
  people: Person[];
  /** Sends this person's updates to the server (acknowledged) and, unless `relay` is false, to everyone else online. */
  deliver: (person: Person, relay?: boolean) => void;
  /** This person goes offline. */
  drop: (person: Person) => void;
  /** This person comes back and joins with the server's state; their updates are then delivered. */
  rejoin: (person: Person) => void;
  unmount: () => void;
};

/** The document normalized through the schema, as the editor would hold it. */
export function pageDoc(...content: DocNode[]): PageDocJSON {
  return pageDocSchema.nodeFromJSON({ type: "doc", content }).toJSON() as PageDocJSON;
}

export const p = (id: string, text: string): DocNode => ({ type: "paragraph", attrs: { blockId: id }, content: text === "" ? [] : [{ type: "text", text }] });

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Opens the page for two people, A and B (or the people named). */
export async function openRoom(doc: PageDocJSON, names: string[] = ["A", "B"]): Promise<Room> {
  const server = docToYDoc(doc);
  const people: Person[] = [];
  const unmounts: (() => void)[] = [];
  for (const name of names) {
    const socket = new FakeSocket();
    const provider = new PageLiveProvider(socket, PAGE, { id: `user-${name}`, name, color: "#7C6FF7" });
    void provider.connect();
    socket.last("page:join").ack?.(joinAck(server));
    let editor: Editor | null = null;
    const view = render(<LiveEditor provider={provider} onEditor={(made) => (editor = made)} />);
    unmounts.push(() => view.unmount());
    await waitFor(() => editor !== null && editor.state.doc.childCount > 0, `${name}'s editor`);
    people.push({ name, socket, provider, editor: editor!, delivered: 0 });
  }

  const deliver = (person: Person, relay = true) => {
    act(() => {
      for (;;) {
        const sent = person.socket.of("page:update");
        if (person.delivered >= sent.length) return;
        const next = sent[person.delivered]!;
        person.delivered += 1;
        if (!person.socket.connected) continue;
        const update = next.payload["update"];
        if (!(update instanceof Uint8Array)) continue;
        Y.applyUpdate(server, update);
        ackUpdate(person.socket, next);
        if (!relay) continue;
        for (const other of people) {
          if (other !== person && other.socket.connected) other.socket.serve("page:update", { pageId: PAGE, update });
        }
      }
    });
  };

  const drop = (person: Person) => {
    act(() => person.socket.drop());
    // Updates sent and never answered are sent again after the re-join.
    person.delivered = person.socket.of("page:update").length;
  };

  const rejoin = (person: Person) => {
    act(() => {
      person.socket.reconnect();
      person.socket.last("page:join").ack?.(joinAck(server));
    });
    deliver(person);
  };

  return {
    server,
    people,
    deliver,
    drop,
    rejoin,
    unmount: () => {
      for (const unmount of unmounts) unmount();
      for (const person of people) person.provider.destroy();
    },
  };
}

/** Each top-level block as `id:text` (a table as its rows' texts joined with "|"). */
export function blockTexts(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.forEach((node) => {
    if (node.type.name === "table") {
      const rows: string[] = [];
      node.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(cell.textContent));
        rows.push(cells.join(","));
      });
      out.push(`${String(node.attrs.blockId)}:${rows.join("|")}`);
    } else out.push(`${String(node.attrs.blockId)}:${node.textContent}`);
  });
  return out;
}

/** The same, read from a shared document. */
export function serverTexts(server: Y.Doc): string[] {
  const editorless = pageDocSchema.nodeFromJSON(yDocToDoc(server));
  const out: string[] = [];
  editorless.forEach((node) => {
    if (node.type.name === "table") {
      const rows: string[] = [];
      node.forEach((row) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(cell.textContent));
        rows.push(cells.join(","));
      });
      out.push(`${String(node.attrs.blockId)}:${rows.join("|")}`);
    } else out.push(`${String(node.attrs.blockId)}:${node.textContent}`);
  });
  return out;
}

/** Every textblock as `the types above it:text`, in document order. */
export function textblocks(editor: Editor): string[] {
  return textblocksOf(editor.state.doc);
}

/** The same, read from a shared document. */
export function serverTextblocks(server: Y.Doc): string[] {
  return textblocksOf(pageDocSchema.nodeFromJSON(yDocToDoc(server)));
}

function textblocksOf(doc: PMNode): string[] {
  const out: string[] = [];
  const walk = (node: PMNode, above: string[]) => {
    node.forEach((child) => {
      if (child.isTextblock) out.push(`${[...above, child.type.name].join("/")}:${child.textContent}`);
      else walk(child, [...above, child.type.name]);
    });
  };
  walk(doc, []);
  return out;
}

/** Puts the cursor at the end of the text of the node at `pos` (a textblock). */
export function cursorAtEndOfTextblock(editor: Editor, match: (text: string) => boolean): void {
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target >= 0) return false;
    if (node.isTextblock && match(node.textContent)) target = pos + node.nodeSize - 1;
    return true;
  });
  if (target < 0) throw new Error("no such text");
  editor.commands.setTextSelection(target);
}
