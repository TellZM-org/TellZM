import { pushAll } from "./read-util.js";
import type { DocNode } from "./types.js";

/**
 * A small inline Markdown reader for strings that older writers stored as
 * text (assistant tools write `{text: "**b** ..."}`).
 *
 * It understands exactly: **bold**, ~~strike~~, *italic* / _italic_, `code`,
 * [text](url), the mention spelling [@label](mention:kind:id) and line breaks.
 * Everything else, including an opener that never closes, is kept as literal
 * text. A character is either consumed as the marker of a mark it produced,
 * consumed as the backslash of an escape (`\\*` is a literal `*`), or kept in a
 * text node; none is dropped. A backslash that is not followed by one of the
 * seven marker characters (`\\ * _ ` [ ] ~`) is an ordinary character.
 *
 * `~~x~~` and `](mention:` are new readings (the writer in markdown-write.ts
 * emits them so strike and mentions survive an assistant tool's round trip).
 * Production holds no stored text containing either (measured), so reading
 * them as marks changes no converted block.
 */

type State = { link?: string; bold: boolean; italic: boolean; strike: boolean };

const PLAIN: State = { bold: false, italic: false, strike: false };

/**
 * How a backslash is read. `escape` (the default): a backslash before a marker
 * character is consumed and the character kept literal — Markdown a caller
 * sends now (assistant tools, `{text}` in a write), and the writer's own
 * escapes (R-B6). `literal`: a backslash is an ordinary character and escapes
 * nothing — text an older editor stored and showed as typed (a heading, a list
 * item, a table cell: `\\server\share`), read or converted (fix round 1 of
 * phase 9, C2).
 */
export type BackslashMode = "escape" | "literal" | "commonmark";

// `commonmark` (fix round 2 of phase 9, N2): a backslash before any ASCII punctuation is consumed — a stored
// top-level paragraph, whose text `main` reads with CommonMark's escapes.

/** The marker characters a backslash escapes in `escape` mode. */
const MARKER_ESCAPES = "\\*_`[]~";
/** CommonMark's escapable characters: every ASCII punctuation character. */
const ASCII_PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

function isAlnum(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
}

function isSpace(ch: string | undefined): boolean {
  return ch === undefined || /\s/.test(ch);
}

function textNode(text: string, state: State): DocNode {
  const marks: NonNullable<DocNode["marks"]> = [];
  // Order is the order the document schema keeps marks in: link, bold, italic, strike.
  if (state.link !== undefined) marks.push({ type: "link", attrs: { href: state.link } });
  if (state.bold) marks.push({ type: "bold" });
  if (state.italic) marks.push({ type: "italic" });
  if (state.strike) marks.push({ type: "strike" });
  return marks.length > 0 ? { type: "text", text, marks } : { type: "text", text };
}

/** The characters a backslash escapes in the string being read, or null (literal); set for one synchronous parse. */
let escapes: string | null = MARKER_ESCAPES;

/** Whether the character at `k` is escaped: preceded by an odd run of backslashes (never in `literal` mode). */
function isEscaped(s: string, k: number): boolean {
  if (escapes === null) return false;
  let n = 0;
  while (s[k - 1 - n] === "\\") n++;
  return n % 2 === 1;
}

/** The index of the `**` that closes a bold run opened before `from`, or -1. */
function findBoldClose(s: string, from: number): number {
  for (let k = from + 1; k < s.length - 1; k++) {
    if (s[k] === "*" && s[k + 1] === "*" && !isSpace(s[k - 1]) && !isEscaped(s, k)) return k;
  }
  return -1;
}

/** The index of the `~~` that closes a strike run opened before `from`, or -1. */
function findStrikeClose(s: string, from: number): number {
  for (let k = from + 1; k < s.length - 1; k++) {
    if (s[k] === "~" && s[k + 1] === "~" && !isSpace(s[k - 1]) && !isEscaped(s, k)) return k;
  }
  return -1;
}

/** The index of the single `marker` that closes an italic run opened before `from`, or -1. */
function findItalicClose(s: string, marker: string, from: number): number {
  for (let k = from + 1; k < s.length; k++) {
    if (s[k] !== marker) continue;
    if (isSpace(s[k - 1]) || s[k - 1] === marker || isEscaped(s, k)) continue;
    if (s[k + 1] === marker || isAlnum(s[k + 1])) continue;
    return k;
  }
  return -1;
}

/** The index of the next run of exactly `n` backticks at or after `from`, or -1. */
function findCodeClose(s: string, from: number, n: number): number {
  let k = s.indexOf("`", from);
  while (k !== -1) {
    let m = 1;
    while (s[k + m] === "`") m++;
    if (m === n) return k;
    k = s.indexOf("`", k + m);
  }
  return -1;
}

const LINK = /\[([^[\]]+)\]\(([^\s()]+)\)/y;

/** [@label](mention:kind:id): the only spelling that becomes a mention node; the label has no bracket. */
const MENTION = /\[@([^[\]\r\n]+)\]\(mention:(page|task|user):([A-Za-z0-9_-]{1,64})\)/y;

/** Only these targets become links; anything else (javascript:, data:, vbscript:, ...) stays literal. `/\host` is not a path: browsers read it as `//host`. */
export const SAFE_TARGET = /^(?:https?:\/\/|mailto:|tel:|\/(?!\\)|\.\/|\.\.\/|#)/i;

function parseSpans(s: string, state: State): DocNode[] {
  const nodes: DocNode[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) nodes.push(textNode(buffer, state));
    buffer = "";
  };
  const plain = state.link === undefined && !state.bold && !state.italic && !state.strike;

  // A closer search that finds nothing from `from` finds nothing from any later
  // point either (closers depend only on their own neighbours), so remember the
  // earliest failure per marker. Without it every unmatched opener rescans the
  // rest of the string and a long run of them is quadratic.
  const failedFrom: Record<string, number> = {};
  const search = (key: string, from: number, find: () => number): number => {
    if (from >= (failedFrom[key] ?? Number.POSITIVE_INFINITY)) return -1;
    const found = find();
    if (found < 0) failedFrom[key] = from;
    return found;
  };

  let i = 0;
  while (i < s.length) {
    const ch = s[i] as string;

    // A backslash before a marker character (`*`, `_`, `~`, a backtick, `[`, `]` or
    // another backslash) is consumed and the character after it is kept as
    // literal text: it cannot open or close anything. Standard Markdown.
    if (escapes !== null && ch === "\\" && s[i + 1] !== undefined && escapes.includes(s[i + 1] as string)) {
      buffer += s[i + 1] as string;
      i += 2;
      continue;
    }

    // Code: a run of one or two backticks closed by a run of the same length.
    // Longer runs (a code fence) stay literal. Code is read only outside every
    // other mark: a code mark excludes the others, so a span inside bold or a
    // link stays literal rather than losing a mark.
    if (ch === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      if (plain && n <= 2) {
        const end = search(`code${n}`, i + n, () => findCodeClose(s, i + n, n));
        if (end > i + n) {
          flush();
          nodes.push({ type: "text", text: s.slice(i + n, end), marks: [{ type: "code" }] });
          i = end + n;
          continue;
        }
      }
      buffer += s.slice(i, i + n);
      i += n;
      continue;
    }

    if (ch === "*" && s[i + 1] === "*") {
      const close = state.bold || isSpace(s[i + 2]) ? -1 : search("**", i + 2, () => findBoldClose(s, i + 2));
      if (close > 0) {
        flush();
        pushAll(nodes, parseSpans(s.slice(i + 2, close), { ...state, bold: true }));
        i = close + 2;
        continue;
      }
      // Not a bold run: keep both stars literal so the second is not read as italic.
      buffer += "**";
      i += 2;
      continue;
    }

    if (ch === "~" && s[i + 1] === "~") {
      const close = state.strike || isSpace(s[i + 2]) ? -1 : search("~~", i + 2, () => findStrikeClose(s, i + 2));
      if (close > 0) {
        flush();
        pushAll(nodes, parseSpans(s.slice(i + 2, close), { ...state, strike: true }));
        i = close + 2;
        continue;
      }
      // Not a strike run: keep both tildes literal so the second is not read as an opener.
      buffer += "~~";
      i += 2;
      continue;
    }

    if ((ch === "*" || ch === "_") && !state.italic) {
      const prev = s[i - 1];
      const next = s[i + 1];
      if (!isAlnum(prev) && !isSpace(next) && next !== ch) {
        const close = search(ch, i + 1, () => findItalicClose(s, ch, i + 1));
        if (close > i + 1) {
          flush();
          pushAll(nodes, parseSpans(s.slice(i + 1, close), { ...state, italic: true }));
          i = close + 1;
          continue;
        }
      }
    }

    if (ch === "[") {
      // A mention is an atom: it carries no marks, so an enclosing bold or strike run ends at it in the nodes.
      MENTION.lastIndex = i;
      const mention = MENTION.exec(s);
      if (mention) {
        flush();
        nodes.push({ type: "mention", attrs: { kind: mention[2] as string, id: mention[3] as string, label: mention[1] as string } });
        i += mention[0].length;
        continue;
      }
    }

    if (ch === "[" && state.link === undefined) {
      LINK.lastIndex = i;
      const m = LINK.exec(s);
      if (m && SAFE_TARGET.test(m[2] as string)) {
        flush();
        pushAll(nodes, parseSpans(m[1] as string, { ...state, link: m[2] as string }));
        i += m[0].length;
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }
  flush();
  return nodes;
}

function sameMarks(a: DocNode, b: DocNode): boolean {
  return JSON.stringify(a.marks ?? []) === JSON.stringify(b.marks ?? []);
}

/** Inline document nodes for a string: text with marks, and a `hardBreak` for every line break. */
export function parseInlineMarkdown(source: string, opts?: { backslash?: BackslashMode }): DocNode[] {
  const previous = escapes;
  const mode = opts?.backslash ?? "escape";
  escapes = mode === "literal" ? null : mode === "commonmark" ? ASCII_PUNCTUATION : MARKER_ESCAPES;
  try {
    return parseLines(source);
  } finally {
    escapes = previous;
  }
}

function parseLines(source: string): DocNode[] {
  const out: DocNode[] = [];
  source.split(/\r?\n/).forEach((line, index) => {
    if (index > 0) out.push({ type: "hardBreak" });
    for (const node of parseSpans(line, PLAIN)) {
      const last = out[out.length - 1];
      if (last && last.type === "text" && node.type === "text" && sameMarks(last, node)) {
        last.text = `${last.text ?? ""}${node.text ?? ""}`;
      } else {
        out.push(node);
      }
    }
  });
  return out;
}
