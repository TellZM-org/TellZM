/**
 * Files pasted or dropped into the page document are uploaded with the same
 * call as the old paragraph editor (`uploadWorkspaceFile`, given the page's
 * workspace) and inserted when the upload answers (spec 079 T034, R-D6):
 *
 * - an image becomes a top-level `image` node after the block the paste or
 *   drop happened in;
 * - any other file becomes its name, linked to the uploaded file, where the
 *   cursor was (or a paragraph of its own after that block when the cursor has
 *   left it);
 * - never a `media` node.
 *
 * A failed upload is reported through `onError` and inserts nothing.
 */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isLinkHref, isSafeImageSrc } from "@axon/page-doc";
import type { UploadOutcome } from "../../../lib/upload";

export type FileUploadOptions = {
  upload: (file: File) => Promise<UploadOutcome>;
  onError: (message: string) => void;
};

function topLevelIdAt(doc: PMNode, pos: number): { id: string | null; index: number } {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  const index = Math.min($pos.index(0), Math.max(0, doc.childCount - 1));
  const node = doc.maybeChild(index);
  const id: unknown = node?.attrs.blockId;
  return { id: typeof id === "string" && id !== "" ? id : null, index };
}

/** The end of the top-level block with this id (or of the block at `fallbackIndex`, or of the document). */
function afterBlock(doc: PMNode, id: string | null, fallbackIndex: number): number {
  let end = -1;
  let indexEnd = -1;
  doc.forEach((node, pos, index) => {
    if (id !== null && node.attrs.blockId === id) end = pos + node.nodeSize;
    if (index === fallbackIndex) indexEnd = pos + node.nodeSize;
  });
  if (end >= 0) return end;
  return indexEnd >= 0 ? indexEnd : doc.content.size;
}

function isImage(file: File, mimeType: string): boolean {
  return mimeType.startsWith("image/") || file.type.startsWith("image/");
}

async function insertFiles(view: EditorView, files: File[], at: number, options: FileUploadOptions): Promise<void> {
  const anchor = topLevelIdAt(view.state.doc, at);
  for (const file of files) {
    const outcome = await options.upload(file);
    if ("error" in outcome) {
      options.onError(outcome.error);
      continue;
    }
    if (view.isDestroyed || !view.editable) return;
    const { url, filename, mimeType } = outcome.data;
    const { state } = view;
    const { schema } = state;
    if (isImage(file, mimeType) && isSafeImageSrc(url) && schema.nodes.image !== undefined) {
      const image = schema.nodes.image.create({ url, alt: filename });
      const end = afterBlock(state.doc, anchor.id, anchor.index);
      view.dispatch(state.tr.insert(end, image).scrollIntoView());
      continue;
    }
    const name = filename !== "" ? filename : file.name;
    const link = schema.marks.link;
    const text = isLinkHref(url) && link !== undefined ? schema.text(name, [link.create({ href: url })]) : schema.text(name);
    const here = topLevelIdAt(state.doc, state.selection.from);
    const { $from } = state.selection;
    if (here.id === anchor.id && $from.parent.inlineContent && $from.parent.type.spec.code !== true) {
      view.dispatch(state.tr.replaceSelectionWith(text, false).scrollIntoView());
      continue;
    }
    const paragraph = schema.nodes.paragraph;
    if (paragraph === undefined) continue;
    const end = afterBlock(state.doc, anchor.id, anchor.index);
    const tr = state.tr.insert(end, paragraph.create(null, text));
    tr.setSelection(TextSelection.near(tr.doc.resolve(end + 1)));
    view.dispatch(tr.scrollIntoView());
  }
}

export const fileUploadKey = new PluginKey("pageDocFileUpload");

export const fileUpload = Extension.create<FileUploadOptions>({
  name: "pageDocFileUpload",

  addOptions() {
    return { upload: async () => ({ error: "Uploads are not available here." }), onError: () => {} };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin({
        key: fileUploadKey,
        props: {
          handlePaste(view, event) {
            const files = Array.from(event.clipboardData?.files ?? []);
            if (files.length === 0 || !view.editable) return false;
            void insertFiles(view, files, view.state.selection.from, options);
            return true;
          },
          handleDrop(view, event, _slice, moved) {
            if (moved || !view.editable) return false;
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (files.length === 0) return false;
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
            event.preventDefault();
            void insertFiles(view, files, at, options);
            return true;
          },
        },
      }),
    ];
  },
});
