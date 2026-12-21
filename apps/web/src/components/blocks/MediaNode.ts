/**
 * `media` — a Tiptap block node for a file attached inside rich text.
 *
 * Renders an inline <img> for images and a download chip for everything else,
 * so one node covers both cases. Built on @tiptap/core rather than pulling in
 * @tiptap/extension-image, which handles only images and would still leave
 * files unsolved.
 *
 * The node stores a URL, never bytes — uploads go through the workspace's
 * validated storage pipeline first (see uploadMedia in TiptapEditor).
 */

import { Node, mergeAttributes } from "@tiptap/core";

export type MediaAttrs = {
  src: string;
  alt: string | null;
  mimeType: string | null;
  filename: string | null;
};

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    media: {
      setMedia: (attrs: Partial<MediaAttrs> & { src: string }) => ReturnType;
    };
  }
}

function isImage(mimeType: string | null, src: string): boolean {
  if (mimeType) return mimeType.startsWith("image/");
  return /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(src);
}

export const MediaNode = Node.create({
  name: "media",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      mimeType: { default: null },
      filename: { default: null },
    };
  },

  parseHTML() {
    return [
      // Our own serialized form.
      { tag: "a[data-media]" },
      // Plain images, so pasted HTML and pre-existing content still load.
      {
        tag: "img[src]",
        getAttrs: (el) => {
          const src = (el as HTMLElement).getAttribute("src");
          if (!src) return false;
          return {
            src,
            alt: (el as HTMLElement).getAttribute("alt"),
            mimeType: null,
            filename: null,
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes, node }) {
    const attrs = node.attrs as MediaAttrs;
    if (isImage(attrs.mimeType, attrs.src ?? "")) {
      return [
        "img",
        mergeAttributes(HTMLAttributes, {
          src: attrs.src,
          alt: attrs.alt ?? attrs.filename ?? "",
          class: "rounded-md max-w-full h-auto my-2 border border-border",
        }),
      ];
    }
    return [
      "a",
      mergeAttributes(HTMLAttributes, {
        "data-media": "file",
        href: attrs.src,
        target: "_blank",
        rel: "noopener noreferrer",
        class:
          "inline-flex items-center gap-1.5 px-2 py-1 my-1 text-xs no-underline border border-border rounded bg-surface-2/40 text-text hover:border-accent/40",
      }),
      `📎 ${attrs.filename ?? "Attachment"}`,
    ];
  },

  addCommands() {
    return {
      setMedia:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: {
              src: attrs.src,
              alt: attrs.alt ?? null,
              mimeType: attrs.mimeType ?? null,
              filename: attrs.filename ?? null,
            },
          }),
    };
  },

  /** Keep copy-as-markdown working — tiptap-markdown asks each node how to
   *  serialize itself, and without this the node would vanish on copy. */
  addStorage() {
    return {
      markdown: {
        serialize(
          state: { write: (s: string) => void; closeBlock: (n: unknown) => void },
          node: { attrs: MediaAttrs },
        ) {
          const { src, alt, filename, mimeType } = node.attrs;
          const label = alt ?? filename ?? "";
          state.write(isImage(mimeType, src ?? "") ? `![${label}](${src})` : `[${label}](${src})`);
          state.closeBlock(node);
        },
        parse: {},
      },
    };
  },
});
