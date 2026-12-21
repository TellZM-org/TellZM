"use client";

/**
 * The page editor: the whole page is one Tiptap document (spec 079, T032).
 *
 * Two ways to edit, chosen by `usePageLive` (Phase 7):
 * - Live: the editor is bound to the page's shared Yjs document
 *   (`PageLiveProvider`): Collaboration, cursors, the shared undo of this
 *   person's own changes. Nothing is PUT while the page is live.
 * - REST: the document is built from the page's rows with the package's row
 *   rule (`rowToNode`; a row it cannot hold is carried as an opaque island and
 *   sent back as `{ id, opaque: true }`), and saved by itself through
 *   `PUT /pages/:pageId/document` (`usePageDocumentSave`).
 *
 * Handing over (trap 1): a page whose REST saver still has something to store
 * stays REST until it is stored; then it joins live. A live page that leaves
 * live with changes the server did not acknowledge (the socket went, a long
 * disconnect, the server's live layer is off) hands them to a new REST saver,
 * based on a fresh read of the page, which stores them. With
 * `NEXT_PUBLIC_REALTIME_ENABLED` unset the page is REST, as before Phase 7.
 *
 * Who may build an editor, and from what (phase 6 fix round 1, C1/C2/C3/I1):
 * - An editor instance has one access and one base, taken together: its
 *   document, its `contentVersion` and `canEdit` come from the same page
 *   answer, or all from one saver.
 * - The first editor of a page is built from an answer fetched after this
 *   editor mounted (`fresh`: the route's own answer, when it was fetched after
 *   the route mounted and is not older than what this tab stored; otherwise
 *   the editor reads the page itself), and only when no earlier saver of the
 *   page holds anything. While an earlier saver is still sending, the editor
 *   waits for it, at most 5 s, and the header shows that saver's state; when
 *   it is Offline or stopped with unsaved text, or still sending after 5 s,
 *   the editor is built from that saver's latest document and goes on with
 *   it, so a person who comes back finds their text. Before anything is known
 *   the status is empty, never "Saved" (fix round 2, R3).
 * - A later answer of the route (`page`) builds the editor again (a new
 *   generation) when nothing is pending and it is newer (a higher
 *   `contentVersion`) or brings other access; "The page was reloaded." shows
 *   when the content differs. An answer older than the saver's version is
 *   ignored (the editor's own saves, a read sent before a save answered).
 *   While something is pending nothing is rebuilt; an answer that takes edit
 *   access away stops saving (`forbidden`). The check runs in a layout effect,
 *   so no keystroke lands between it and the rebuild (R5).
 *
 * An ended sign-in (T101): a 401 on a save, on the read of the page or on the
 * live connection, or nobody signed in any more with text not stored, shows
 * "Your session has ended. Sign in to keep editing." with a link that opens
 * sign-in in a new tab. The text stays on the screen and leaving asks while
 * it is not stored; the save goes on once the same person is signed in again
 * (`saverRegistry.ts`, `usePageDocumentSave.ts`), never as anyone else.
 *
 * Opening a page never saves it. `canEdit` false: a read-only editor,
 * "Read-only", no slash menu, no gutter, no save. When saving stops the editor
 * becomes read-only with the reason and a Reload button that asks first while
 * text is not stored; the text stays and can be selected and copied.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import { AttrStep, ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { LIVE_UPDATE_MAX_BYTES, PAGE_DOCUMENT_BODY_MAX_BYTES } from "@axon/shared-types";
import type { PageDTO } from "@axon/shared-types";
import { fetchPageDetail, pageKeys, recordSavedDocument } from "../../../hooks/usePages";
import { api } from "../../../lib/api-client";
import { ApiError } from "../../../lib/api-client";
import { apiPath } from "../../../lib/api-path";
import { onSessionOwnerChange } from "../../../lib/session-owner";
import { ask } from "../../../lib/question";
import { useSocketAuthRefused } from "../../../lib/socket-store";
import { useCreateWhiteboardInPage } from "../../../hooks/useWhiteboards";
import { reloadPage } from "../../../lib/navigate";
import { uploadWorkspaceFile } from "../../../lib/upload";
import { WhiteboardChooser } from "../../whiteboard/WhiteboardChooser";
import { FormulaChooser } from "../../formula/FormulaChooser";
import { BLOCK_ITEMS } from "../BlockCommandMenu";
import { blockDrop } from "./blockDrop";
import { blockIdPlugin } from "./blockIdPlugin";
import { ASKED_DELETE_META, FLOW_BLOCK_TYPES, allowedBlockTypes, insertBlock, isSlashPlace, moveBlock, topLevelAt, topLevelById } from "./blockCommands";
import type { InsertTarget } from "./blockCommands";
import { BlockGutter, blockSide } from "./DragHandle";
import type { GutterTarget } from "./DragHandle";
import { LiveUndoSteps, RestHistory, oneUndoStep } from "./docHistory";
import { newBlockId, webPageDocExtensions } from "./extensions";
import { FormatToolbar } from "./FormatToolbar";
import { fileUpload } from "./fileUpload";
import { markdownPaste } from "./markdownPaste";
import { largeBlockSpellcheck } from "./largeBlockSpellcheck";
import { SavedIslands } from "./savedIslands";
import { documentFromRows, saveBodyOf, saveBodyOfRows } from "./saveBody";
import { attachSaver, createSaver, discardSaver, pendingSaverOf, storedVersionOf } from "./saverRegistry";
import { SlashMenu } from "./SlashMenu";
import { TableControls } from "./TableControls";
import type { SaveState } from "./SaveStatus";
import { usePageDocumentSave } from "./usePageDocumentSave";
import type { DocumentSaver, SaveStop, ServerWriteOutcome } from "./usePageDocumentSave";
import { usePageLive } from "./usePageLive";
import type { PageLive } from "./usePageLive";
import { carryOnto } from "./liveCarry";
import type { LiveCarry } from "./liveCarry";
import type { LiveMessage, LivePeer, LiveResetReason, LiveState, PageLiveProvider } from "./PageLiveProvider";
import type { LostKind } from "./liveRescue";
import { liveExtensions, trackPosition } from "./liveEditor";
import type { TrackedPosition } from "./liveEditor";
import { RemoteTransactionGuard, isFromYjs } from "./remoteOrigin";
import { useLiveIslands } from "./liveIslands";
import { PageTextPlaceholder } from "./PageTextPlaceholder";

export { documentFromRows } from "./saveBody";

export type PageDocEditorProps = {
  /**
   * The page route's latest answer. Its id chooses the page; its title labels
   * the editor; a later answer may build the editor again (see above). The
   * document, version and access of the editor come from one answer only.
   */
  page: PageDTO;
  /** `page` was fetched after the route mounted (React Query's `isFetchedAfterMount`). */
  fresh?: boolean;
  /** "live": live when the flag, the socket and the server allow it, REST otherwise. "rest": REST only. */
  mode: "rest" | "live";
  /** Told every time the save status changes, for the page header. */
  onSaveState?: (state: SaveState) => void;
  /** Told who else is on the page (live only; empty otherwise), for the page header. */
  onPeers?: (peers: LivePeer[]) => void;
};

const STOP_MESSAGES: Record<SaveStop, string> = {
  conflict: "This page changed elsewhere. Reload to continue.",
  liveSession: "This page is being edited live. Reload to join.",
  invalid: "This page could not be saved: the server refused the change. Your text is still here; copy what you need, then reload.",
  forbidden: "This page could not be saved: you can no longer edit it. Your text is still here; copy what you need, then reload.",
  unsavable: "This page could not be saved: part of it cannot be stored as it is. Your text is still here; copy what you need, then reload.",
};

/** The sign-in ended (T101). */
export const SESSION_ENDED_MESSAGE = "Your session has ended. Sign in to keep editing.";

/** Says the sign-in ended, with a link that opens sign-in in a new tab (the text here stays as it is). */
export function SessionEndedBanner({ className = "" }: { className?: string }) {
  return (
    <div role="alert" data-session-ended="" className={`mb-3 flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-text ${className}`}>
      <span className="flex-1">{SESSION_ENDED_MESSAGE}</span>
      <a
        href="/sign-in"
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        Sign in
      </a>
    </div>
  );
}

/**
 * The save state of a live page as the header shows it: disconnected because the server refused the sign-in is an
 * ended session, not "Offline" (T101).
 */
export function liveSaveState(state: LiveState, authRefused: boolean): SaveState {
  return authRefused && state.phase === "offline" ? "signedOut" : state.save;
}

/** A whiteboard the server created whose page could not be read back yet. */
const UNREAD_NOTICE = "The whiteboard was created. Reload the page to see it.";

const RELOAD_CONFIRM = "Your latest changes are not saved. Reload anyway and lose them?";

/** The form removed by a keyboard change (T102): undo brings it back, with its submissions. */
export const FORM_DELETED_NOTICE = "Form deleted. Undo brings it back with its submissions.";

/**
 * The message of a reset (R1): where the changes the replaced document held went, and, apart from that, whether
 * this tab's own changes that were not stored went with it.
 */
export function resetMessage(state: { resetReason?: string; resetLostChanges?: boolean; resetDropped?: "version" | "partial" | "lost" }): string {
  if (state.resetReason !== "external") {
    const base = RESET_MESSAGES[state.resetReason as keyof typeof RESET_MESSAGES] ?? LIVE_MESSAGES.external;
    // A restore or an upgrade that kept unprojected changes as a version says where they went too (round 3, M5).
    if (state.resetDropped === "version") return `${base} ${KEPT_SUFFIX}`;
    if (state.resetDropped === "partial") return `${base} ${PARTLY_KEPT_SUFFIX}`;
    if (state.resetDropped === "lost") return `${base} ${LOST_SUFFIX}`;
    return base;
  }
  const own = state.resetLostChanges === true ? " Some of what you just typed was not saved." : "";
  if (state.resetDropped === "version") return LIVE_MESSAGES.externalKept + own;
  if (state.resetDropped === "partial") return LIVE_MESSAGES.externalPartlyKept + own;
  if (state.resetDropped === "lost" || state.resetLostChanges === true) return LIVE_MESSAGES.externalLost;
  return LIVE_MESSAGES.external;
}

const KEPT_SUFFIX = "Recent changes are in the page's version history.";
const PARTLY_KEPT_SUFFIX = "Recent changes are in the page's version history, except some that could not be kept.";
const LOST_SUFFIX = "Some recent changes could not be saved.";

/** Messages of the live page (T042), exact text. */
export const LIVE_MESSAGES = {
  reconnecting: "Reconnecting…",
  epoch: "The page was reloaded. Edits you made while disconnected were not saved.",
  restore: "This page was restored to an earlier version.",
  upgrade: "This page was updated from its template.",
  external: "The page was reloaded.",
  /** A reset that discarded changes of this tab the server had not acknowledged (C2). */
  externalLost: "The page was reloaded. Some of what you just typed was not saved.",
  /** A reset whose replaced document held changes no row did, kept as a version (round 2 of phases 10-11, R1). */
  externalKept: "The page was reloaded. Recent changes are in the page's version history.",
  externalPartlyKept: "The page was reloaded. Recent changes are in the page's version history, except some that could not be kept.",
  tooLarge: "This content is too large to add in one go.",
  /** The same, when text typed after it was discarded with it (T104). */
  tooLargeAfter: "This content is too large to add in one go. What you typed after it was not saved either.",
  /** While the page waits to be read again after such a change (T084 review round 2). */
  tooLargePending: "This content is too large to add in one go. The page will be read again as it is stored: what you type until then will not be kept.",
  /** The page was read again and changes made before it that were not saved yet went with it too. */
  tooLargeBefore: "This content is too large to add in one go. What you typed just before it that was not saved yet, and anything typed after it, was not saved either.",
  limit: "This tab has too many pages open. Reload to edit.",
  full: "Too many people are on this page right now. You can read it; reload to try again.",
  unsent: "Your latest changes were not saved: you can no longer edit this page. Copy what you need, then reload.",
  gone: "This page is no longer available to you.",
} as const;

const RESET_MESSAGES: Record<LiveResetReason, string> = {
  epoch: LIVE_MESSAGES.epoch,
  restore: LIVE_MESSAGES.restore,
  upgrade: LIVE_MESSAGES.upgrade,
  external: LIVE_MESSAGES.external,
};

export function noticeMessage(actorName: string): string {
  return `${actorName} changed the block you were editing.`;
}

/**
 * Text this person typed into a block someone else deleted (T104), or a tool or a restore replaced (T084), before it
 * was stored: shown so it can be copied.
 */
export function lostTextMessage(texts: string[], kinds: ReadonlySet<LostKind> = new Set(["deleted"])): string {
  const what = kinds.has("deleted") && kinds.has("replaced") ? "deleted or replaced blocks" : kinds.has("replaced") ? "replaced a block" : "deleted a block";
  return `Someone ${what} you were typing in, so this was not saved: “${texts.map((text) => text.trim()).join(" … ")}”`;
}

function docJSON(editor: Editor): PageDocJSON {
  const json: DocNode = editor.state.doc.toJSON();
  return { type: "doc", content: json.content ?? [] };
}

/** A transaction whose every step only sets a `blockId` (the id plugin's own repair, or new ids after BLOCK_ID_TAKEN). */
function isIdsOnly(tr: Transaction): boolean {
  return tr.steps.length > 0 && tr.steps.every((step) => step instanceof AttrStep && step.attr === "blockId");
}

/**
 * The bytes of the REST save of a document (`PUT /pages/:pageId/document`), or null when it cannot be turned into a
 * body. The version is counted at its largest, so the measure is never below the real request.
 */
export function restSaveBytes(doc: PMNode): number | null {
  const json: DocNode = doc.toJSON();
  const body = saveBodyOf({ type: "doc", content: json.content ?? [] });
  if (body === null) return null;
  return new TextEncoder().encode(JSON.stringify({ baseVersion: Number.MAX_SAFE_INTEGER, blocks: body.blocks })).length;
}

/**
 * REST mode (T084, item 1): a paste or a drop that would make the page's save larger than the API takes
 * (`PAGE_DOCUMENT_BODY_MAX_BYTES`, answered 413, which stops saving) is refused before it reaches the page, and the
 * person is told; what they type afterwards saves as usual. Live mode has its own limit, per change (the provider).
 */
function restSizeGuard(onTooLarge: () => void) {
  return Extension.create({
    name: "pageDocRestSizeGuard",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey("pageDocRestSizeGuard"),
        filterTransaction(tr) {
          const event: unknown = tr.getMeta("uiEvent");
          if (!tr.docChanged || (event !== "paste" && event !== "drop")) return true;
          const bytes = restSaveBytes(tr.doc);
          if (bytes === null || bytes <= PAGE_DOCUMENT_BODY_MAX_BYTES) return true;
          onTooLarge();
          return false;
        },
      }),
    ],
  });
}

/**
 * The size of what a transaction puts into the document, in the editor's own count (one per character, one or two
 * per node). The change it makes in the shared document is never smaller in bytes: a character takes at least a
 * byte and a node several.
 */
function insertedSize(tr: Transaction): number {
  let size = 0;
  for (const step of tr.steps) if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) size += step.slice.content.size;
  return size;
}

/**
 * Live mode (T084, fourth round): a paste or a drop whose content alone is over what one change may carry
 * (`LIVE_UPDATE_MAX_BYTES`) is refused before it reaches the page, as REST mode refuses one, and the person is told.
 * Before, it was put into the page and the shared document and then taken back (the provider): on UAT that froze
 * the tab for about 2 s at 1.2 MB and 4 to 5 s at 2.2 MB, and a paste over a selection, which cannot be taken back
 * in place, had the page read again and lost what was typed meanwhile. Now nothing is inserted, a selection it
 * would have replaced stays, and nothing is read again. A change under this measure whose update is still over
 * the limit (text of several bytes a character) is taken back by the provider as before.
 */
function liveSizeGuard(onTooLarge: () => void) {
  return Extension.create({
    name: "pageDocLiveSizeGuard",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: new PluginKey("pageDocLiveSizeGuard"),
        filterTransaction(tr) {
          const event: unknown = tr.getMeta("uiEvent");
          if (!tr.docChanged || (event !== "paste" && event !== "drop")) return true;
          if (insertedSize(tr) <= LIVE_UPDATE_MAX_BYTES) return true;
          onTooLarge();
          return false;
        },
      }),
    ],
  });
}

const FORM_HAS_SUBMISSIONS = "This form has submissions. Delete the form anyway?";
const FORM_SUBMISSIONS_UNKNOWN = "The form's submissions could not be checked. Delete the form anyway?";

/**
 * Before the block menu deletes a block: a form with submissions, or one whose
 * submissions cannot be counted, asks first (the API's own list, one item), in
 * the app's question dialog (T102).
 */
async function askBeforeDeleting(pageId: string, block: PMNode): Promise<boolean> {
  if (block.type.name !== "island" || block.attrs.blockType !== "form") return true;
  const id: unknown = block.attrs.blockId;
  if (typeof id !== "string" || id === "") return true;
  let question: string | null;
  try {
    const answer = await api.get<{ items?: unknown[] }>(`${apiPath`/pages/${pageId}/blocks/${id}/submissions`}?limit=1`);
    question = Array.isArray(answer.items) && answer.items.length === 0 ? null : FORM_HAS_SUBMISSIONS;
  } catch {
    question = FORM_SUBMISSIONS_UNKNOWN;
  }
  return question === null || ask({ title: "Delete the form?", message: question, confirm: "Delete", tone: "danger" });
}

/** The ids of the forms (form islands, at any depth) in a document. */
function formIds(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === "island" && node.attrs.blockType === "form" && typeof node.attrs.blockId === "string" && node.attrs.blockId !== "") ids.add(node.attrs.blockId);
    return node.type.name !== "island";
  });
  return ids;
}

/**
 * Forms a keyboard change removed (Delete, Backspace, cut, typing or pasting over a selection; T102): a change of
 * this person, undoable, that is not the block menu's delete (which asked first) and not an undo or redo.
 */
export function formsRemovedBy(tr: Transaction, after: PMNode): string[] {
  if (!tr.docChanged || isFromYjs(tr) || isHistoryTransaction(tr) || tr.getMeta("addToHistory") === false || tr.getMeta(ASKED_DELETE_META) === true) return [];
  const now = formIds(after);
  return Array.from(formIds(tr.before)).filter((id) => !now.has(id));
}

/**
 * A form removed from the keyboard is an undo step of its own, so the notice's Undo brings back the form and nothing
 * else: typing just before it is not undone with it (the live undo manager joins changes made within 500 ms). Live
 * mode only: the REST history keeps them apart already. Its priority puts its plugin before `LiveUndoSteps`, whose filter reads the mark it sets
 * (Tiptap runs the plugins of later extensions of equal priority first).
 */
const FormDeleteUndoStep = Extension.create({
  name: "pageDocFormDeleteUndoStep",
  priority: 101,
  addProseMirrorPlugins: () => [
    new Plugin({
      key: new PluginKey("pageDocFormDeleteUndoStep"),
      filterTransaction(tr) {
        if (formsRemovedBy(tr, tr.doc).length > 0) oneUndoStep(tr);
        return true;
      },
    }),
  ],
});

/**
 * A form removed from the keyboard is not asked about, since undo brings it back with its submissions; a short
 * notice with Undo says so instead (T102). It stays until it is used or dismissed, the form is back, or the next
 * change of this person (Undo would then undo that change instead).
 */
function useFormDeletedNotice(editor: Editor | null): { shown: boolean; undo: () => void; dismiss: () => void } {
  const [removed, setRemoved] = useState<string[]>([]);
  const removedRef = useRef(removed);
  removedRef.current = removed;
  useEffect(() => {
    if (editor === null) return;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const gone = formsRemovedBy(transaction, editor.state.doc);
      if (gone.length > 0) {
        setRemoved(gone);
        return;
      }
      if (removedRef.current.length === 0) return;
      const ownChange = !isFromYjs(transaction) && !isHistoryTransaction(transaction) && !isIdsOnly(transaction);
      const present = formIds(editor.state.doc);
      if (ownChange || removedRef.current.every((id) => present.has(id))) setRemoved([]);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);
  const undo = useCallback(() => {
    setRemoved([]);
    if (editor !== null && !editor.isDestroyed) editor.chain().focus().undo().run();
  }, [editor]);
  const dismiss = useCallback(() => setRemoved([]), []);
  return { shown: removed.length > 0, undo, dismiss };
}

const slashKey = new PluginKey("pageDocSlash");

/** "/" typed in an empty text block (not code, not a toggle's summary) opens the block menu instead of inserting the character. */
function slashTrigger(open: (pos: number) => void) {
  return Extension.create({
    name: "pageDocSlash",
    addProseMirrorPlugins: () => [
      new Plugin({
        key: slashKey,
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== "/" || !view.editable || from !== to) return false;
            const $from = view.state.doc.resolve(from);
            if ($from.depth === 0) return false;
            const pos = $from.before($from.depth);
            if (!isSlashPlace(view.state.doc, pos)) return false;
            open(pos);
            return true;
          },
        },
      }),
    ],
  });
}

/** Mod-Shift-ArrowUp/ArrowDown moves the block the cursor is in, like the handle's arrow keys. */
function blockMoveKeys(announce: (message: string) => void) {
  const move = (editor: Editor, delta: -1 | 1): boolean => {
    if (!editor.isEditable) return false;
    const at = topLevelAt(editor, editor.state.selection.from);
    if (at === null) return false;
    const moved = moveBlock(editor, at.index, delta);
    if (moved !== null) announce(`Moved block to position ${moved.position} of ${moved.count}.`);
    return true;
  };
  return Extension.create({
    name: "pageDocBlockMoveKeys",
    addKeyboardShortcuts: () => ({
      "Mod-Shift-ArrowUp": ({ editor }) => move(editor, -1),
      "Mod-Shift-ArrowDown": ({ editor }) => move(editor, 1),
    }),
  });
}

// ─── Sessions: what one editor instance is built from ─────────────────────────

type Session = {
  /** Part of the instance's key: a new generation is a new editor. */
  generation: number;
  doc: PageDocJSON;
  canEdit: boolean;
  /** The `contentVersion` it was built at (the saver's own version once it saves). */
  version: number;
  /** Null for a read-only editor. */
  saver: DocumentSaver | null;
  /** A read-only editor showing live changes that could not be stored. */
  unsent?: boolean;
};

type AnswerOptions = {
  /** A join refused for a limit: the page is read, never saved through the route (R-D14). */
  readOnly?: boolean;
  /** Live changes the server did not acknowledge: the new saver stores them on top of this answer. */
  carry?: LiveCarry | null;
};

function sessionFromAnswer(qc: QueryClient, answer: PageDTO, generation: number, opts: AnswerOptions = {}): Session {
  const pageId = answer.id;
  const doc = documentFromRows(answer.blocks ?? []);
  const canEdit = answer.canEdit === true && opts.readOnly !== true;
  const version = answer.contentVersion;
  const carry = opts.carry ?? null;
  /** What the editor was last given from a carry: edits made after it are this person's too. */
  let shown: PageDocJSON = doc;
  const saver = canEdit
    ? createSaver({
        pageId,
        initialDoc: doc,
        baseVersion: version,
        onStored: (blocks, stored, changedIslands) => {
          recordSavedDocument(qc, pageId, blocks, stored);
          for (const id of changedIslands) void qc.invalidateQueries({ queryKey: pageKeys.embed(pageId, id) });
        },
        // The save met a version newer than this read (the live document was stored meanwhile, I-B): the
        // blocks changed live, then those changed here since, go onto the page read again.
        recarry:
          carry === null
            ? undefined
            : (fresh, now) => {
                const server = documentFromRows(fresh.blocks ?? []);
                const handed = carryOnto(server, carry);
                if (handed.kind === "conflict") return null;
                const onto = handed.kind === "same" ? server : handed.doc;
                const since = carryOnto(onto, { base: shown, mine: now });
                if (since.kind === "conflict") return null;
                shown = since.kind === "same" ? onto : since.doc;
                return shown;
              },
      })
    : null;
  if (carry !== null) {
    // Only the blocks changed live since nothing was unacknowledged, put onto what the server holds now (C3).
    const carried = carryOnto(doc, carry);
    if (carried.kind === "same") return { generation, doc, canEdit, version, saver };
    if (saver === null) return { generation, doc: carry.mine, canEdit, version, saver, unsent: true };
    if (carried.kind === "conflict") {
      // Another person changed one of those blocks too: nothing is sent, the text stays on the screen.
      saver.stopConflict();
      return { generation, doc: carry.mine, canEdit, version, saver };
    }
    shown = carried.doc;
    saver.onDocChange(carried.doc);
    return { generation, doc: carried.doc, canEdit, version, saver };
  }
  return { generation, doc, canEdit, version, saver };
}

function sessionFromSaver(saver: DocumentSaver, generation: number): Session {
  return { generation, doc: saver.latestDocument(), canEdit: true, version: saver.version, saver };
}

/** How long a new editor waits for an earlier save of its page before it shows that saver's text. */
export const EARLIER_SAVE_WAIT_MS = 5_000;

/**
 * Waits while the saver is sending, at most `EARLIER_SAVE_WAIT_MS`, telling
 * `onState` what it shows meanwhile. Resolves "settled" once it is no longer
 * busy (stored, Offline or stopped), "timeout" if it still is.
 */
function waitForSaver(saver: DocumentSaver, onState: (state: SaveState) => void, cancelled: () => boolean): Promise<"settled" | "timeout"> {
  return new Promise((resolve) => {
    let done = false;
    let unsubscribe: () => void = () => {};
    const finish = (how: "settled" | "timeout") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(how);
    };
    const check = () => {
      if (done) return;
      const snapshot = saver.getSnapshot();
      if (!cancelled()) onState(snapshot.state);
      if (!snapshot.busy) finish("settled");
    };
    const timer = setTimeout(() => finish("timeout"), EARLIER_SAVE_WAIT_MS);
    unsubscribe = saver.subscribe(check);
    check();
  });
}


/** `useLayoutEffect` in the browser; nothing to lay out on the server. */
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** `failed` with `signedOut`: the read was refused because the sign-in ended (T101). */
type Opening = { kind: "waiting" } | { kind: "failed"; signedOut?: boolean } | { kind: "open"; session: Session };

/** The editor of one page; `PageDocEditor` keys it by page id, so another page is another host. */
export function PageDocEditor(props: PageDocEditorProps) {
  return <PageDocHost key={props.page.id} {...props} />;
}

/** Live or REST for one page (see the top of this file). */
function PageDocHost(props: PageDocEditorProps) {
  const { page, mode, onPeers } = props;
  const pageId = page.id;
  // A REST saver of this page with something to store keeps the page REST until it is stored (trap 1).
  const [earlierHold, setEarlierHold] = useState(() => pendingSaverOf(pageId) !== null);
  const [sessionHold, setSessionHold] = useState(false);
  useEffect(() => {
    const earlier = pendingSaverOf(pageId);
    if (earlier === null) {
      setEarlierHold(false);
      return;
    }
    const check = () => setEarlierHold(earlier.getSnapshot().pending);
    const off = earlier.subscribe(check);
    check();
    return off;
  }, [pageId]);
  const live = usePageLive(pageId, mode === "live" && !earlierHold && !sessionHold);
  /** Once the REST editor was shown, a join in progress keeps it on the screen instead of an empty page. */
  const restShown = useRef(false);

  const peersRef = useRef(onPeers);
  peersRef.current = onPeers;
  const peers = live.mode === "live" ? live.peers : null;
  useEffect(() => {
    peersRef.current?.(peers ?? []);
  }, [peers]);

  if (live.mode === "live" && live.provider !== null && live.state !== null) {
    restShown.current = false;
    return <LiveSession page={page} provider={live.provider} state={live.state} onSaveState={props.onSaveState} />;
  }
  // Until the page is live or REST, its text is shown where the editor will be, read-only (T100).
  if (live.mode === "pending" && !restShown.current) return <PageTextPlaceholder page={page} />;
  restShown.current = true;
  // A refusal or a hand-over from live builds the REST editor again, from a read made now.
  const restKey = `${live.refused?.reason ?? ""}:${live.carry !== null ? "carry" : ""}`;
  return <RestHost key={restKey} {...props} live={live} onHold={setSessionHold} />;
}

type RestHostProps = PageDocEditorProps & {
  live: PageLive;
  /** Told whether this host's saver has something to store: the page joins live only when it has not. */
  onHold: (pending: boolean) => void;
};

/** A REST editor: what one editor instance is built from, and when it is built again. */
function RestHost({ page, fresh, onSaveState, live, onHold }: RestHostProps) {
  const qc = useQueryClient();
  const [opening, setOpening] = useState<Opening>({ kind: "waiting" });
  const [reloaded, setReloaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pageRef = useRef(page);
  pageRef.current = page;
  const freshRef = useRef(fresh === true);
  freshRef.current = fresh === true;
  /**
   * A retry after a failed opening reads the page, whatever the route holds: the route's `fresh` counts its failed
   * reads too (React Query's `isFetchedAfterMount`), so its answer may be one from before the sign-in ended.
   */
  const rereadRef = useRef(false);
  const sessionRef = useRef<Session | null>(null);
  /** The route's answer last looked at: a later one is a new object. */
  const seenRef = useRef<PageDTO | null>(null);
  const generationRef = useRef(0);

  const reportRef = useRef(onSaveState);
  reportRef.current = onSaveState;
  const handoverRef = useRef({ carry: live.carry, readOnly: live.refused?.reason !== undefined });
  const holdRef = useRef(onHold);
  holdRef.current = onHold;
  const refusedReason = live.refused?.reason;

  const show = useCallback((session: Session) => {
    sessionRef.current = session;
    seenRef.current = pageRef.current;
    setOpening({ kind: "open", session });
  }, []);

  // The first editor of the page.
  useEffect(() => {
    let cancelled = false;
    const pageId = pageRef.current.id;
    void (async () => {
      let waited = false;
      for (;;) {
        const earlier = pendingSaverOf(pageId);
        if (earlier === null) break;
        if (!earlier.getSnapshot().busy) {
          // Offline, or stopped with unsaved text: the person's text is in that saver.
          if (!cancelled) show(sessionFromSaver(earlier, ++generationRef.current));
          return;
        }
        // Sending: its answer decides what the page holds. Meanwhile the header shows that saver's state.
        waited = true;
        const how = await waitForSaver(earlier, (state) => reportRef.current?.(state), () => cancelled);
        if (cancelled) return;
        if (how === "timeout" && earlier.getSnapshot().pending) {
          // Never an empty page for long: show the text of the saver, which goes on with its send.
          show(sessionFromSaver(earlier, ++generationRef.current));
          return;
        }
      }
      const given = pageRef.current;
      const { carry, readOnly } = handoverRef.current;
      const reread = rereadRef.current;
      rereadRef.current = false;
      let answer: PageDTO | null = null;
      // Changes handed over from live are stored on top of a read made now, never on an older answer.
      if (!waited && !reread && carry === null && freshRef.current && given.contentVersion >= storedVersionOf(pageId)) {
        answer = given;
      } else {
        let signedOut = false;
        try {
          answer = await fetchPageDetail(pageId);
        } catch (error) {
          answer = null;
          signedOut = error instanceof ApiError && error.status === 401;
        }
        if (cancelled) return;
        if (answer === null || answer.id !== pageId || typeof answer.contentVersion !== "number") {
          setOpening({ kind: "failed", signedOut });
          return;
        }
        // The route shows this answer too (a read it sent earlier is older).
        void qc.cancelQueries({ queryKey: pageKeys.detail(pageId) });
        qc.setQueryData(pageKeys.detail(pageId), answer);
      }
      if (cancelled) return;
      show(sessionFromAnswer(qc, answer, ++generationRef.current, { carry, readOnly }));
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, qc, show]);

  // A later answer of the route. A layout effect: the check and the rebuild happen in one go, before any keystroke (R5).
  useClientLayoutEffect(() => {
    const session = sessionRef.current;
    if (session === null || page === seenRef.current) return;
    seenRef.current = page;
    const saver = session.saver;
    const version = saver !== null ? saver.version : session.version;
    if (typeof page.contentVersion !== "number" || page.contentVersion < version) return;
    const canEdit = page.canEdit === true;
    if (saver !== null && saver.getSnapshot().pending) {
      // The next save answers for newer content; access taken away stops it now.
      if (!canEdit) saver.stopForbidden();
      return;
    }
    if (canEdit === session.canEdit && page.contentVersion === version) return;
    const before = saveBodyOf(saver !== null ? saver.latestDocument() : session.doc)?.key;
    const after = saveBodyOfRows(page.blocks ?? [])?.key;
    setReloaded(before !== after);
    show(sessionFromAnswer(qc, page, ++generationRef.current, { readOnly: handoverRef.current.readOnly }));
  }, [page, qc, show]);

  const retry = useCallback(() => {
    rereadRef.current = true;
    setOpening({ kind: "waiting" });
    setAttempt((value) => value + 1);
  }, []);

  // Whether this editor's saver has something to store: the page joins live only once it has not (trap 1).
  const openSaver = opening.kind === "open" ? opening.session.saver : null;
  useEffect(() => {
    if (openSaver === null) {
      holdRef.current(false);
      return;
    }
    const check = () => holdRef.current(openSaver.getSnapshot().pending);
    const off = openSaver.subscribe(check);
    check();
    return () => {
      off();
      holdRef.current(false);
    };
  }, [openSaver]);

  if (opening.kind === "failed" && opening.signedOut === true) return <SignedOutPage page={page} onSaveState={onSaveState} onRetry={retry} />;
  if (opening.kind === "failed") {
    return (
      <div role="alert" className="mx-14 my-3 flex items-center gap-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text">
        <span className="flex-1">This page could not be loaded.</span>
        <button
          type="button"
          onClick={retry}
          className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Try again
        </button>
      </div>
    );
  }
  // While an earlier save of this page is still out, its text is newer than the route's answer: that is shown.
  if (opening.kind === "waiting") return <PageTextPlaceholder page={page} doc={pendingSaverOf(page.id)?.latestDocument()} />;
  return (
    <>
      {refusedReason !== undefined && (
        <div role="status" className="mx-14 mb-3 flex items-center gap-3 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm text-text">
          <span className="flex-1">{refusedReason === "limit" ? LIVE_MESSAGES.limit : LIVE_MESSAGES.full}</span>
        </div>
      )}
      {opening.session.unsent === true && (
        <div role="alert" className="mx-14 mb-3 flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-text">
          <span className="flex-1">{LIVE_MESSAGES.unsent}</span>
        </div>
      )}
      {reloaded && (
        <div className="mx-14 mb-3 flex items-center gap-3 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm text-text">
          <span role="status" className="flex-1">
            The page was reloaded.
          </span>
          <button type="button" onClick={() => setReloaded(false)} className="text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Dismiss
          </button>
        </div>
      )}
      <PageDocInstance key={opening.session.generation} source={{ kind: "rest", session: opening.session }} page={page} onSaveState={onSaveState} />
    </>
  );
}

/**
 * The page could not be read because the sign-in ended (T101): the route's last answer stays on the screen, read-only,
 * with the message. The read is made again when the tab gets the focus back or someone is signed in again.
 */
function SignedOutPage({ page, onSaveState, onRetry }: { page: PageDTO; onSaveState?: (state: SaveState) => void; onRetry: () => void }) {
  const qc = useQueryClient();
  const [session] = useState(() => sessionFromAnswer(qc, page, 0, { readOnly: true }));
  const reportRef = useRef(onSaveState);
  reportRef.current = onSaveState;
  const report = useCallback(() => reportRef.current?.("signedOut"), []);
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  useEffect(() => {
    const again = () => retryRef.current();
    window.addEventListener("focus", again);
    const off = onSessionOwnerChange((next) => {
      if (next !== null) again();
    });
    return () => {
      window.removeEventListener("focus", again);
      off();
    };
  }, []);
  return (
    <>
      <SessionEndedBanner className="mx-14" />
      <PageDocInstance source={{ kind: "rest", session }} page={page} onSaveState={report} />
    </>
  );
}

type LiveSessionProps = { page: PageDTO; provider: PageLiveProvider; state: LiveState; onSaveState?: (state: SaveState) => void };

/** `sticky`: the banner stays at the top of the view while the page scrolls under it, on an opaque backing. */
function Banner({ tone, message, onDismiss, sticky = false }: { tone: "info" | "warning"; message: string; onDismiss?: () => void; sticky?: boolean }) {
  const colors = tone === "info" ? "border-info/40 bg-info/10" : "border-warning/40 bg-warning/10";
  const banner = (
    <div role={tone === "info" ? "status" : "alert"} className={`${sticky ? "" : "mx-14 mb-3 "}flex items-center gap-3 rounded-lg border ${colors} px-3 py-2 text-sm text-text`}>
      <span className="flex-1">{message}</span>
      {onDismiss !== undefined && (
        <button type="button" onClick={onDismiss} className="text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Dismiss
        </button>
      )}
    </div>
  );
  return sticky ? <div className="sticky top-2 z-30 mx-14 mb-3 rounded-lg bg-surface shadow-sm">{banner}</div> : banner;
}

const LIVE_MESSAGE_TEXT: Record<LiveMessage, string> = {
  reconnecting: LIVE_MESSAGES.reconnecting,
  too_large: LIVE_MESSAGES.tooLarge,
  too_large_after: LIVE_MESSAGES.tooLargeAfter,
  too_large_pending: LIVE_MESSAGES.tooLargePending,
  too_large_before: LIVE_MESSAGES.tooLargeBefore,
  unsent: LIVE_MESSAGES.unsent,
};

/** A live page: the editor of the provider's current document and the live messages (T042). */
function LiveSession({ page, provider, state, onSaveState }: LiveSessionProps) {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => provider.onNotice((n) => setNotice(noticeMessage(n.actorName))), [provider]);
  const [lost, setLost] = useState<{ texts: string[]; kinds: ReadonlySet<LostKind> }>({ texts: [], kinds: new Set() });
  useEffect(
    () => provider.onLostText((texts, kind) => setLost((shown) => ({ texts: [...shown.texts, ...texts], kinds: new Set([...shown.kinds, kind]) }))),
    [provider],
  );

  const authRefused = useSocketAuthRefused();
  const reportRef = useRef(onSaveState);
  reportRef.current = onSaveState;
  const shownSave = liveSaveState(state, authRefused);
  useEffect(() => {
    if (!state.synced) reportRef.current?.(shownSave);
  }, [state.synced, shownSave]);

  if (state.phase === "gone") return <Banner tone="warning" message={LIVE_MESSAGES.gone} />;
  // Disconnected because the server refused the sign-in: the session ended, not a reconnect (T101).
  const signedOut = shownSave === "signedOut";
  // Also while the socket is up and the join is not answered yet ("joining"): the tab is not in the page's room, the
  // status says Offline (T084, fourth round), and the banner says what is going on until the join is answered.
  const reconnecting = !signedOut && (state.phase === "offline" || state.phase === "joining" || state.message === "reconnecting");
  const message = state.message !== undefined && state.message !== "reconnecting" ? LIVE_MESSAGE_TEXT[state.message] : null;
  return (
    <>
      {signedOut && <SessionEndedBanner className="mx-14" />}
      {reconnecting && <Banner tone="info" message={LIVE_MESSAGES.reconnecting} />}
      {state.resetReason !== undefined && (
        <Banner
          tone="info"
          message={resetMessage(state)}
          onDismiss={() => provider.clearReset()}
        />
      )}
      {/* What happened to this person's own text stays in sight while they scroll, wherever they are on the page (T084). */}
      {message !== null && (
        <Banner tone="warning" sticky message={message} onDismiss={state.message === "too_large" || state.message === "too_large_after" || state.message === "too_large_before" ? () => provider.clearReset() : undefined} />
      )}
      {notice !== null && <Banner tone="info" sticky message={notice} onDismiss={() => setNotice(null)} />}
      {lost.texts.length > 0 && <Banner tone="warning" sticky message={lostTextMessage(lost.texts, lost.kinds)} onDismiss={() => setLost({ texts: [], kinds: new Set() })} />}
      {state.synced ? (
        <PageDocInstance key={`live-${state.generation}`} source={{ kind: "live", provider }} page={page} onSaveState={onSaveState} />
      ) : (
        <PageTextPlaceholder page={page} />
      )}
    </>
  );
}

/** `track`: live only, the target's place kept across changes from the shared document (trap 6). */
type SlashState = { target: InsertTarget; side: "left" | "right"; top: number; allowed: ReadonlySet<string> | null; track: TrackedPosition | null };
type ChooserState =
  | { kind: "whiteboard" | "diagram"; blockType: "whiteboard_embed" | "diagram_embed"; target: InsertTarget; track: TrackedPosition | null }
  | { kind: "formula"; blockType: "formula"; target: InsertTarget; track: TrackedPosition | null };

/** The target where it is now: in live mode through its tracked place (null when what it was in is gone). */
function targetNow(target: InsertTarget, track: TrackedPosition | null): InsertTarget | null {
  if (track === null) return target;
  const pos = track.get();
  return pos === null ? null : { ...target, pos };
}

const MENU_TYPES: readonly string[] = BLOCK_ITEMS.map((item) => item.type);

function editorAttributes(title: string, editable: boolean): Record<string, string> {
  return {
    role: "textbox",
    "aria-label": `${title || "Untitled"}, page content`,
    "aria-multiline": "true",
    ...(editable ? {} : { "aria-readonly": "true" }),
  };
}

function topLevelIdAt(editor: Editor, pos: number): string | null {
  const at = topLevelAt(editor, pos);
  if (at === null) return null;
  const id: unknown = editor.state.doc.child(at.index).attrs.blockId;
  return typeof id === "string" && id !== "" ? id : null;
}

function isEmptyTextblockAt(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  return node !== null && node.isTextblock && node.content.size === 0;
}

type InstanceSource = { kind: "rest"; session: Session } | { kind: "live"; provider: PageLiveProvider };

type InstanceProps = { source: InstanceSource; page: PageDTO; onSaveState?: (state: SaveState) => void };

const NO_SESSION: Session = { generation: 0, doc: { type: "doc", content: [] }, canEdit: false, version: 0, saver: null };

/** The provider's state, re-rendering on each change. */
function useLiveState(provider: PageLiveProvider | null): LiveState | null {
  const subscribe = useCallback((onChange: () => void) => (provider === null ? () => undefined : provider.onState(onChange)), [provider]);
  const read = useCallback(() => (provider === null ? null : provider.getState()), [provider]);
  return useSyncExternalStore(subscribe, read, read);
}

/** One editor, built once from its session (REST) or bound to one live document. */
function PageDocInstance({ source, page, onSaveState }: InstanceProps) {
  const qc = useQueryClient();
  const pageId = page.id;
  const workspaceId = page.workspaceId;
  const provider = source.kind === "live" ? source.provider : null;
  const session = source.kind === "rest" ? source.session : NO_SESSION;
  const saver = session.saver;
  const liveState = useLiveState(provider);
  // One source for whether this person may edit (trap 9): the live state in live mode, the session in REST.
  const canEdit = liveState !== null ? liveState.canEdit : session.canEdit;
  const [initialDoc] = useState(() => session.doc);
  // A read-only editor never saves: every island is as the server holds it.
  const [ownIslands] = useState(() => new SavedIslands(provider !== null ? documentFromRows(page.blocks ?? []) : session.doc));
  const savedIslands = saver?.islands ?? ownIslands;
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [chooser, setChooser] = useState<ChooserState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const createWhiteboard = useCreateWhiteboardInPage();
  const providerRef = useRef(provider);
  providerRef.current = provider;
  /** Live: a place kept across remote changes; REST: none (positions are used as they are). */
  const track = useCallback((pos: number): TrackedPosition | null => {
    const current = editorRef.current;
    return providerRef.current === null || current === null ? null : trackPosition(current, pos);
  }, []);

  const save = usePageDocumentSave(saver);
  const saveRef = useRef(save);
  saveRef.current = save;

  const announce = useCallback((message: string) => {
    // A repeated message is still announced: clear, then set.
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(message), 0);
  }, []);
  const announceRef = useRef(announce);
  announceRef.current = announce;

  const openSlashAt = useCallback((pos: number) => {
    const current = editorRef.current;
    if (current === null) return;
    const node = current.state.doc.nodeAt(pos);
    setSlash({
      target: { mode: "replace", pos },
      side: blockSide(node?.attrs.dir, node?.textContent ?? ""),
      top: topOf(current, pos),
      allowed: allowedBlockTypes(current.state.doc, pos, MENU_TYPES),
      track: track(pos),
    });
  }, [track]);
  const openSlashRef = useRef(openSlashAt);
  openSlashRef.current = openSlashAt;

  const startsEditable = canEdit && (saver === null || saver.getSnapshot().stopped === null);
  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: startsEditable,
      // Live: the content is the shared document's; nothing is set here (opening writes nothing, trap 2).
      ...(provider === null ? { content: initialDoc } : {}),
      extensions: [
        // Live: access can be given while the page is open, so the views follow the editor's own editable flag.
        ...webPageDocExtensions({ pageId, workspaceId, editable: provider !== null || canEdit, saved: savedIslands }),
        ...(provider === null
          ? [RestHistory, restSizeGuard(() => setNotice(LIVE_MESSAGES.tooLarge))]
          : [...liveExtensions(provider), FormDeleteUndoStep, LiveUndoSteps, RemoteTransactionGuard, liveSizeGuard(() => provider.tellTooLarge())]),
        markdownPaste,
        largeBlockSpellcheck,
        fileUpload.configure({
          upload: (file) => uploadWorkspaceFile(workspaceId, file),
          onError: (message) => setNotice(`Upload failed: ${message}`),
        }),
        slashTrigger((pos) => openSlashRef.current(pos)),
        blockMoveKeys((message) => announceRef.current(message)),
        blockDrop,
        // Last in the list, so its plugin runs first (Tiptap runs later extensions' plugins first):
        // its paste filter sees every pasted slice before any other plugin acts on it.
        blockIdPlugin,
      ],
      // Tiptap applies changed options on a render: the label follows the title, and a stop makes the editor say it is read-only.
      editorProps: { attributes: editorAttributes(page.title, startsEditable) },
      onCreate: ({ editor: created }) => {
        saveRef.current.rebase(docJSON(created));
      },
      onUpdate: ({ editor: updated, transaction }) => {
        saveRef.current.onDocChange(() => docJSON(updated), { idsOnly: isIdsOnly(transaction) });
      },
      onDestroy: () => {
        editorRef.current = null;
      },
    },
    [],
  );

  // Commands reach the editor from the first render it is in (Tiptap's `create` event comes a tick later),
  // and none reaches it once this instance is gone (Tiptap destroys the editor a tick after the unmount).
  useEffect(() => {
    if (editor === null) return;
    editorRef.current = editor;
    return () => {
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor]);

  // The saver serves this editor while it is open; closing it sends what is pending and leaves the saver to finish.
  useEffect(() => {
    if (saver === null || editor === null) return;
    return attachSaver(saver, {
      document: () => docJSON(editor),
      giveNewIds: (ids) => {
        if (editor.isDestroyed) return null;
        const wanted = new Set(ids);
        const tr = editor.state.tr;
        let renamed = false;
        editor.state.doc.forEach((node, pos) => {
          if (typeof node.attrs.blockId === "string" && wanted.has(node.attrs.blockId)) {
            tr.setNodeAttribute(pos, "blockId", newBlockId());
            renamed = true;
          }
        });
        if (!renamed) return null;
        // Not an undo step: undo must not bring the taken ids back.
        editor.view.dispatch(tr.setMeta("addToHistory", false));
        return docJSON(editor);
      },
      replace: (doc) => {
        if (editor.isDestroyed) return;
        const node = editor.schema.nodeFromJSON(doc);
        editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, node.content).setMeta("addToHistory", false));
      },
    });
  }, [saver, editor]);

  const authRefused = useSocketAuthRefused();
  const reportedState = liveState !== null ? liveSaveState(liveState, authRefused) : save.state;
  useEffect(() => {
    onSaveState?.(reportedState);
  }, [onSaveState, reportedState]);

  // Live: access taken away (or given) reaches the editor at once, before the next render, and closes what
  // was open on the page (trap 9). The menus, the toolbar and the gutter go with the render that follows.
  useEffect(() => {
    if (provider === null || editor === null) return;
    const apply = (state: LiveState) => {
      if (editor.isDestroyed) return;
      if (editor.isEditable !== state.canEdit) editor.setEditable(state.canEdit);
      if (!state.canEdit) {
        setSlash(null);
        setChooser(null);
      }
    };
    apply(provider.getState());
    return provider.onState(apply);
  }, [provider, editor]);

  useEffect(() => {
    if (editor !== null && save.stopped !== null) {
      editor.setEditable(false);
      setSlash(null);
    }
  }, [editor, save.stopped]);

  const editing = canEdit && save.stopped === null;

  const onReload = useCallback(async () => {
    if (saveRef.current.pending) {
      if (!(await ask({ title: "Reload the page?", message: RELOAD_CONFIRM, confirm: "Reload", cancel: "Keep my text", tone: "danger" }))) return;
      // Stored meanwhile: nothing is lost by reloading, and nothing is dropped.
      if (saveRef.current.pending && saver !== null) discardSaver(saver);
    }
    reloadPage();
  }, [saver]);

  const insertWhiteboard = useCallback(
    async (target: InsertTarget) => {
      const first = editorRef.current;
      if (first === null) return;
      setNotice(null);
      // The block the menu was opened at, by id: positions are computed after the waits.
      const anchorId = topLevelIdAt(first, target.pos);
      const anchorIndex = topLevelAt(first, target.pos)?.index ?? 0;
      const liveProvider = providerRef.current;
      if (liveProvider !== null) {
        // Live: the server makes the board and puts its block into the shared document (C2), which reaches
        // this editor as an update; nobody's typing is reset, so nothing is waited for.
        const now = editorRef.current;
        if (now === null || now.isDestroyed) return;
        const at = (anchorId !== null ? topLevelById(now, anchorId) : null) ?? topLevelAt(now, Math.min(target.pos, now.state.doc.content.size));
        if (at === null) return;
        try {
          await createWhiteboard.mutateAsync({ pageId, title: "Untitled whiteboard", kind: "whiteboard", blockPosition: target.mode === "replace" ? at.index : at.index + 1 });
        } catch {
          setNotice("The whiteboard could not be created. Try again.");
        }
        return;
      }
      const outcome = await saveRef.current.runServerWrite(async (base) => {
        const live = editorRef.current;
        if (live === null || live.isDestroyed) return { kind: "left" };
        const at = (anchorId !== null ? topLevelById(live, anchorId) : null) ?? topLevelAt(live, Math.min(target.pos, live.state.doc.content.size));
        if (at === null) return { kind: "failed" };
        let created: { block: { id: string; props: Record<string, unknown> } };
        try {
          created = await createWhiteboard.mutateAsync({
            pageId,
            title: "Untitled whiteboard",
            kind: "whiteboard",
            blockPosition: target.mode === "replace" ? at.index : at.index + 1,
          });
        } catch {
          return { kind: "failed" };
        }
        // Reads the page and shows the server's block. Until a read succeeds the saver keeps the status from
        // "Saved" and sends nothing, and calls `settle` again with the waits of an Offline save (F2).
        const settle = async (attempts: number): Promise<ServerWriteOutcome> => {
          let fresh: PageDTO | null = null;
          for (let attempt = 0; attempt < attempts && fresh === null; attempt++) {
            try {
              fresh = await fetchPageDetail(pageId);
            } catch {
              fresh = null;
            }
          }
          if (fresh === null || typeof fresh.contentVersion !== "number") return { kind: "unread", reread: () => settle(1) };
          const outcome = place(fresh);
          // The notice of an unread page stays until the page is read.
          setNotice((shown) => (shown === UNREAD_NOTICE ? null : shown));
          return outcome;
        };
        const place = (fresh: PageDTO): ServerWriteOutcome => {
          const rows = fresh.blocks ?? [];
          // Only the new row may differ from what this editor last stored; anything else is someone else's write.
          const others = saveBodyOfRows(rows.filter((row) => row.id !== created.block.id));
          const body = saveBodyOfRows(rows);
          if (others === null || body === null || others.key !== base.savedKey) return { kind: "conflict" };
          qc.setQueryData(pageKeys.detail(pageId), fresh);
          const now = editorRef.current;
          // The person left meanwhile: the row stays where the server put it, the old document is not touched.
          if (now === null || now.isDestroyed || now !== live) return { kind: "left" };
          const anchor = anchorId !== null ? topLevelById(now, anchorId) : null;
          let where: InsertTarget;
          if (anchor !== null) {
            where =
              target.mode === "replace" && isEmptyTextblockAt(now, anchor.pos) ? { mode: "replace", pos: anchor.pos } : { mode: "after", pos: anchor.pos };
          } else {
            const index = Math.max(0, Math.min(anchorIndex, now.state.doc.childCount - 1));
            let pos = 0;
            for (let i = 0; i < index; i++) pos += now.state.doc.child(i).nodeSize;
            where = { mode: "after", pos };
          }
          insertBlock(now, "whiteboard", where, { content: {}, props: created.block.props }, created.block.id);
          return { kind: "stored", version: fresh.contentVersion, body };
        };
        return settle(2);
      });
      if (outcome.kind === "failed") setNotice("The whiteboard could not be created. Try again.");
      if (outcome.kind === "unread") setNotice(UNREAD_NOTICE);
    },
    [createWhiteboard, pageId, qc],
  );

  const choose = useCallback(
    (type: string) => {
      const current = editorRef.current;
      const state = slash;
      setSlash(null);
      if (current === null || state === null) return;
      const found = targetNow(state.target, state.track);
      if (found === null) {
        setNotice("That block could not be inserted here.");
        return;
      }
      let target = found;
      if (target.mode === "replace") {
        // The block the menu was opened in must still be there and empty; otherwise insert after it (top level) or not at all.
        const nested = current.state.doc.resolve(Math.min(target.pos, current.state.doc.content.size)).depth > 0;
        if (!isSlashPlace(current.state.doc, target.pos)) {
          if (nested) {
            setNotice("That block could not be inserted here.");
            return;
          }
          target = { mode: "after", pos: target.pos };
        }
      }
      if (type === "whiteboard") {
        void insertWhiteboard(target);
        return;
      }
      if (type === "formula") {
        setChooser({ kind: "formula", blockType: "formula", target, track: track(target.pos) });
        return;
      }
      if (FLOW_BLOCK_TYPES.has(type)) {
        setChooser({ kind: type === "diagram_embed" ? "diagram" : "whiteboard", blockType: type === "diagram_embed" ? "diagram_embed" : "whiteboard_embed", target, track: track(target.pos) });
        return;
      }
      if (!insertBlock(current, type, target)) setNotice("That block could not be inserted here.");
    },
    [slash, insertWhiteboard, track],
  );

  const cancelSlash = useCallback(
    (typed: string) => {
      const current = editorRef.current;
      const state = slash;
      setSlash(null);
      if (current === null || state === null) return;
      const target = targetNow(state.target, state.track);
      if (target !== null && target.mode === "replace") {
        const node = current.state.doc.nodeAt(target.pos);
        if (node !== null && node.isTextblock) {
          // What was typed stays: "/" and the filter, as text.
          current.chain().focus().insertContentAt(target.pos + 1 + node.content.size, `/${typed}`).run();
          return;
        }
      }
      current.commands.focus();
    },
    [slash],
  );

  const dismissSlash = useCallback(() => setSlash(null), []);

  const askDelete = useCallback((block: PMNode) => askBeforeDeleting(pageId, block), [pageId]);

  const addAfter = useCallback(
    (target: GutterTarget) => {
      setSlash({ target: { mode: "after", pos: target.pos }, side: target.side, top: target.top, allowed: null, track: track(target.pos) });
    },
    [track],
  );

  useLiveIslands(provider, pageId, savedIslands, editor);
  const formDeleted = useFormDeletedNotice(editor);

  return (
    <div className="relative" data-page-doc-editor="">
      {save.state === "signedOut" && <SessionEndedBanner />}
      {save.stopped !== null && (
        <div role="alert" className="mb-3 flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-text">
          <span className="flex-1">{STOP_MESSAGES[save.stopped]}</span>
          <button
            type="button"
            onClick={() => void onReload()}
            className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Reload
          </button>
        </div>
      )}
      {formDeleted.shown && editing && (
        <div role="status" data-form-deleted="" className="mb-3 flex items-center gap-3 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm text-text">
          <span className="flex-1">{FORM_DELETED_NOTICE}</span>
          <button
            type="button"
            onClick={formDeleted.undo}
            aria-label="Undo deleting the form"
            className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Undo
          </button>
          <button type="button" onClick={formDeleted.dismiss} className="text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Dismiss
          </button>
        </div>
      )}
      {notice !== null && (
        <div role="alert" className="mb-3 flex items-center gap-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-text">
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            Dismiss
          </button>
        </div>
      )}
      {editor !== null && editing && (
        <FormatToolbar editor={editor}>
          <TableControls editor={editor} announce={announce} />
        </FormatToolbar>
      )}
      <div ref={setContainer} className="relative px-14">
        {editor !== null && editing && <BlockGutter editor={editor} container={container} onAdd={addAfter} announce={announce} askBeforeDelete={askDelete} />}
        <EditorContent
          editor={editor}
          className="page-doc-content [&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[40vh] [&_.ProseMirror]:py-2"
        />
        {slash !== null && editing && <SlashMenu top={slash.top} side={slash.side} allowed={slash.allowed} onChoose={choose} onCancel={cancelSlash} onDismiss={dismissSlash} />}
      </div>
      {chooser !== null && chooser.kind === "formula" && (
        <FormulaChooser
          workspaceId={workspaceId}
          open
          onClose={() => setChooser(null)}
          onSelect={(formulaId) => {
            const current = editorRef.current;
            const target = targetNow(chooser.target, chooser.track);
            setChooser(null);
            if (current === null) return;
            if (target === null) {
              setNotice("That block could not be inserted here.");
              return;
            }
            insertBlock(current, "formula", target, { content: {}, props: { formulaId } });
          }}
        />
      )}
      {chooser !== null && chooser.kind !== "formula" && (
        <WhiteboardChooser
          workspaceId={workspaceId}
          kind={chooser.kind}
          open
          onClose={() => setChooser(null)}
          onSelect={(whiteboardId) => {
            const current = editorRef.current;
            const target = targetNow(chooser.target, chooser.track);
            setChooser(null);
            if (current === null) return;
            if (target === null) {
              setNotice("That block could not be inserted here.");
              return;
            }
            insertBlock(current, chooser.blockType, target, { content: {}, props: { whiteboardId } });
          }}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

/** Where a block starts, from the top of the editor area (0 without layout). */
function topOf(editor: Editor, pos: number): number {
  const dom = editor.view.nodeDOM(pos);
  const frame = editor.view.dom.parentElement?.parentElement;
  if (!(dom instanceof HTMLElement) || frame === null || frame === undefined) return 0;
  return Math.max(0, dom.getBoundingClientRect().bottom - frame.getBoundingClientRect().top);
}
