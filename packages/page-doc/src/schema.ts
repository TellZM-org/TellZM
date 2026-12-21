import { Extension, getSchema, Node } from "@tiptap/core";
import type { Extensions } from "@tiptap/core";
import { Link } from "@tiptap/extension-link";
import { Mention } from "@tiptap/extension-mention";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import { isLinkHref } from "./href.js";

/**
 * The one ProseMirror schema of a page.
 *
 * The browser editor and the API server both build their document from
 * `pageDocExtensions()`, so a node that exists in one exists in the other. It
 * is headless: no node views, no React, nothing that touches the DOM when the
 * schema is built. The web editor adds node views with
 * `CalloutNode.extend({ addNodeView })` and so on, and adds history or
 * collaboration itself: `pageDocExtensions()` contains no `History`.
 *
 * A page is `block+`. One top-level node is one `PageBlock` row. Text blocks are
 * real nested nodes; an island is one atom that carries its `content` and
 * `props` as attributes, so nothing about it can drift. See `convert.ts`.
 */

/** Nodes that can be a page's top-level node, each of which carries a `blockId` and a `dir`. */
export const TOP_LEVEL_NODE_NAMES = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "horizontalRule",
  "table",
  "callout",
  "toggle",
  "columnList",
  "image",
  "equation",
  "island",
] as const;

/** The nodes whose `props` attribute holds the stored props that are not attributes of the node. */
const EXTRA_PROPS_NODE_NAMES = TOP_LEVEL_NODE_NAMES.filter((name) => name !== "island");

type ReadsAttribute = { getAttribute(name: string): string | null };

/** The text direction of a block. */
export type BlockDirection = "auto" | "ltr" | "rtl";

function readDirection(value: unknown): BlockDirection {
  return value === "ltr" || value === "rtl" ? value : "auto";
}

/**
 * `blockId`, `dir` and `props` on every top-level-capable node.
 *
 * - `blockId` is the row's id (`null` until the editor assigns one). It is
 *   rendered as `data-block-id` but never read back from HTML, so a pasted or
 *   duplicated node arrives without an id and gets a new one. It is not kept
 *   when a node splits: the first half keeps its own id, the second half gets a
 *   new one.
 * - `dir` is `auto`, `ltr` or `rtl`.
 * - `props` holds the stored props that the node has no attribute of its own
 *   for (a callout's `variant`, a column list's `ratio`). `null` when there are
 *   none. Islands keep all of their props in their own `props` attribute.
 *
 * Nested nodes carry the same attributes, always at their defaults.
 */
export const BlockAttributes = Extension.create({
  name: "pageDocBlockAttributes",

  addGlobalAttributes() {
    return [
      {
        types: [...TOP_LEVEL_NODE_NAMES],
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attributes: Record<string, unknown>) => (typeof attributes.blockId === "string" ? { "data-block-id": attributes.blockId } : {}),
          },
          dir: {
            default: "auto",
            parseHTML: (element: ReadsAttribute) => readDirection(element.getAttribute("dir")),
            renderHTML: (attributes: Record<string, unknown>) => ({ dir: readDirection(attributes.dir) }),
          },
        },
      },
      {
        types: [...EXTRA_PROPS_NODE_NAMES],
        attributes: {
          props: {
            default: null,
            rendered: false,
            keepOnSplit: false,
            parseHTML: () => null,
          },
        },
      },
    ];
  },
});

/** A string attribute stored as the HTML attribute `data-<html>`. */
function dataText(name: string, html: string, fallback: string) {
  return {
    default: fallback,
    parseHTML: (element: ReadsAttribute) => element.getAttribute(`data-${html}`) ?? fallback,
    renderHTML: (attributes: Record<string, unknown>) => {
      const value = attributes[name];
      return typeof value === "string" ? { [`data-${html}`]: value } : {};
    },
  };
}

/** A JSON attribute that never reaches the HTML as an attribute value but survives a copy and paste. */
function dataJson(name: string, html: string, fallback: unknown) {
  return {
    default: fallback,
    parseHTML: (element: ReadsAttribute) => {
      const raw = element.getAttribute(`data-${html}`);
      if (raw === null) return fallback;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return fallback;
      }
    },
    renderHTML: (attributes: Record<string, unknown>) => {
      const value = attributes[name];
      return value === undefined || value === null ? {} : { [`data-${html}`]: JSON.stringify(value) };
    },
  };
}

/** A callout: an icon, a colour and nested blocks. */
export const CalloutNode = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      icon: dataText("icon", "icon", "💡"),
      color: dataText("color", "color", "blue"),
    };
  },

  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-callout": "" }, 0];
  },
});

/** A toggle's always-visible line. */
export const ToggleSummaryNode = Node.create({
  name: "toggleSummary",
  content: "inline*",
  defining: true,

  parseHTML() {
    return [{ tag: "summary" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["summary", HTMLAttributes, 0];
  },
});

/** A toggle's folded content. Empty is allowed: an empty toggle is stored with no body. */
export const ToggleBodyNode = Node.create({
  name: "toggleBody",
  content: "block*",
  defining: true,

  parseHTML() {
    return [{ tag: "div[data-toggle-body]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-toggle-body": "" }, 0];
  },
});

/** A toggle: a summary and a body. Whether it is open is a view concern, not part of the document. */
export const ToggleNode = Node.create({
  name: "toggle",
  group: "block",
  content: "toggleSummary toggleBody",
  defining: true,

  parseHTML() {
    return [{ tag: "details" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["details", HTMLAttributes, 0];
  },
});

/** A column. Empty is allowed: an empty column is stored with no content. */
export const ColumnNode = Node.create({
  name: "column",
  content: "block*",
  isolating: true,

  parseHTML() {
    return [{ tag: "div[data-column]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-column": "" }, 0];
  },
});

/** Columns side by side. The ratio and count a page was stored with live in the node's `props`. */
export const ColumnListNode = Node.create({
  name: "columnList",
  group: "block",
  content: "column+",
  isolating: true,

  parseHTML() {
    return [{ tag: "div[data-column-list]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-column-list": "" }, 0];
  },
});

/** A block equation. The expression is an attribute: one unit, never edited as nested text. */
export const EquationNode = Node.create({
  name: "equation",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      expression: dataText("expression", "expression", ""),
    };
  },

  parseHTML() {
    return [{ tag: "div[data-equation]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-equation": "" }];
  },
});

/** An image block: a url, alternative text and an optional width. */
export const ImageNode = Node.create({
  name: "image",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      url: {
        default: "",
        parseHTML: (element: ReadsAttribute) => element.getAttribute("src") ?? "",
        renderHTML: (attributes: Record<string, unknown>) => (typeof attributes.url === "string" && attributes.url !== "" ? { src: attributes.url } : {}),
      },
      alt: {
        default: "",
        parseHTML: (element: ReadsAttribute) => element.getAttribute("alt") ?? "",
        renderHTML: (attributes: Record<string, unknown>) => (typeof attributes.alt === "string" ? { alt: attributes.alt } : {}),
      },
      width: {
        default: null,
        parseHTML: (element: ReadsAttribute) => {
          const raw = element.getAttribute("width");
          if (raw === null || raw === "") return null;
          const n = Number(raw);
          return Number.isFinite(n) ? n : raw;
        },
        renderHTML: (attributes: Record<string, unknown>) => (attributes.width === null || attributes.width === undefined ? {} : { width: String(attributes.width) }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "img[src]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["img", HTMLAttributes];
  },
});

/**
 * Every island block (embed, button, form, progress, whiteboard, ...) as one atom.
 *
 * `blockType` is the row's `type`; `content` and `props` are the row's `content`
 * and `props`, exactly as stored. A nested island (inside a column or a toggle)
 * is the same node with no block id.
 */
export const IslandNode = Node.create({
  name: "island",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      blockType: dataText("blockType", "block-type", ""),
      content: dataJson("content", "content", null),
      props: dataJson("props", "props", null),
    };
  },

  parseHTML() {
    return [{ tag: "div[data-island]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-island": "" }];
  },
});

/**
 * An inline mention. `kind` says what `id` is (a page, a task or a user); `label` is the text shown.
 * Tiptap's own `mentionSuggestionChar` attribute is left out: with one kind per
 * mention the trigger character carries no information.
 */
export const PageMention = Mention.extend({
  addAttributes() {
    return {
      kind: dataText("kind", "kind", "user"),
      id: {
        default: null,
        parseHTML: (element: ReadsAttribute) => element.getAttribute("data-id"),
        renderHTML: (attributes: Record<string, unknown>) => (typeof attributes.id === "string" ? { "data-id": attributes.id } : {}),
      },
      label: {
        default: null,
        parseHTML: (element: ReadsAttribute) => element.getAttribute("data-label"),
        renderHTML: (attributes: Record<string, unknown>) => (typeof attributes.label === "string" ? { "data-label": attributes.label } : {}),
      },
    };
  },
});

/**
 * The link mark. Its only attribute is `href` (a stored link carries nothing
 * else), and only targets that Task 2's parser accepts may be links: http,
 * https, mailto, tel, relative paths and `#`. Anything else renders with an
 * empty `href` here and is removed by `convert.ts`.
 */
export const SafeLink = Link.extend({
  addAttributes() {
    return {
      href: { default: null },
    };
  },
});

/**
 * The extensions of a page document. Headless: no node views, no DOM, no
 * History (the web editor adds history or collaboration itself).
 */
export function pageDocExtensions(): Extensions {
  return [
    StarterKit.configure({
      history: false,
      heading: { levels: [1, 2, 3, 4] },
    }),
    SafeLink.configure({
      openOnClick: false,
      defaultProtocol: "https",
      HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      isAllowedUri: (url) => isLinkHref(url),
    }),
    Table,
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    PageMention,
    BlockAttributes,
    CalloutNode,
    ToggleNode,
    ToggleSummaryNode,
    ToggleBodyNode,
    ColumnListNode,
    ColumnNode,
    EquationNode,
    ImageNode,
    IslandNode,
  ];
}

/** The schema built from `pageDocExtensions()`. */
export const pageDocSchema = getSchema(pageDocExtensions());
