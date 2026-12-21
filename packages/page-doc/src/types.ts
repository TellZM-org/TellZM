/** One node of a ProseMirror document in its JSON form. */
export type DocNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

/** The whole page as one Tiptap document. */
export type PageDocJSON = { type: "doc"; content: DocNode[] };

/** A page block row as it is stored: `direction` may be missing on older rows. */
export type StoredBlock = {
  id: string;
  type: string;
  content: unknown;
  props: unknown;
  direction?: string;
};

/** A page block row after normalisation: every field present and valid. */
export type CanonicalBlock = {
  id: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  direction: "auto" | "ltr" | "rtl";
};
