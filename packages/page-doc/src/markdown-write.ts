import { SAFE_TARGET, parseInlineMarkdown } from "./markdown-inline.js";
import { MAX_DEPTH, isRec, mentionText, pushAll, str } from "./read-util.js";
import type { Mark } from "./read-util.js";
import type { DocNode } from "./types.js";

// ─── Inline Markdown writer ──────────────────────────────────────────────────
//
// `inlineToMarkdown` is the inverse of `parseInlineMarkdown` as far as that is
// possible: for the inline nodes the parser can produce,
// parse(write(nodes)) equals the nodes. Characters the parser reads as
// formatting are escaped with a backslash and little else is. Where no spelling
// round-trips, the writer keeps the TEXT exact and drops only the mark:
//  1. bold or italic around edge whitespace: the whitespace leaves the mark;
//  2. an italic run next to a letter or digit (the parser cannot open or close
//     emphasis there): the italic is dropped;
//  3. code the parser cannot fence (it starts or ends with a backtick, or holds
//     runs of exactly one and exactly two backticks): the code mark is dropped;
//  4. a link whose text holds `[` or `]`: the link is dropped;
//  5. a link whose target is not a safe `[^\s()]+` target: the link is dropped;
//  6. code together with another mark: only code is written;
//  7. a mention that has no spelling is written as the text "@label" and is not
//     read back as a node: its label holds `[`, `]` or a line break, its kind is
//     not page, task or user, or its id does not match [A-Za-z0-9_-]{1,64};
//     every other mention is `[@label](mention:kind:id)` and round-trips;
//  8. unknown marks (underline, highlight, ...) are not written; strike is
//     `~~x~~` and round-trips like bold;
//  9. a carriage return right before a hard break is lost to line-ending
//     normalisation;
// 10. bold, italic or strike cut by a link whose target holds `*`, `_` or `~~`:
//     the whitespace at the cut leaves the mark (the link is written outside);
// 11. an italic run ending in `*` or `_` that touches a bold marker, when no
//     marker choice spells it: the italic is dropped.
// The result of each line is checked by parsing it again; a spelling that does
// not give back what was intended is replaced by the next simpler one, down to
// escaped plain text.

type MentionSeg = { kind: string; id: string | undefined; label: string };
type Seg = { text: string; bold: boolean; italic: boolean; strike: boolean; code: boolean; href?: string; mention?: MentionSeg };

function sameSegKind(a: Seg, b: Seg): boolean {
  if (a.mention || b.mention) return false;
  return a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.code === b.code && a.href === b.href;
}

function mergeSegs(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    if (s.text === "") continue;
    const last = out[out.length - 1];
    if (last && sameSegKind(last, s)) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/** The lines of inline nodes as marked segments; a hard break and a newline in text both start a line. */
function toLines(nodes: unknown): Seg[][] {
  const lines: Seg[][] = [[]];
  const add = (seg: Seg) => (lines[lines.length - 1] as Seg[]).push(seg);
  const visit = (list: unknown, depth: number) => {
    if (!Array.isArray(list) || depth > MAX_DEPTH) return;
    for (const n of list) {
      if (!isRec(n)) continue;
      if (n.type === "hardBreak") {
        lines.push([]);
      } else if (n.type === "text") {
        const marks: Mark[] = Array.isArray(n.marks) ? n.marks.filter((m): m is Mark => isRec(m) && typeof m.type === "string") : [];
        const code = marks.some((m) => m.type === "code");
        const linkMark = marks.find((m) => m.type === "link");
        const href = isRec(linkMark?.attrs) ? str(linkMark.attrs.href) : undefined;
        const bold = !code && marks.some((m) => m.type === "bold");
        const italic = !code && marks.some((m) => m.type === "italic");
        const strike = !code && marks.some((m) => m.type === "strike");
        (str(n.text) ?? "").split(/\r?\n/).forEach((piece, index) => {
          if (index > 0) lines.push([]);
          if (piece !== "") add(code ? { text: piece, bold: false, italic: false, strike: false, code: true } : { text: piece, bold, italic, strike, code: false, ...(href !== undefined ? { href } : {}) });
        });
      } else if (n.type === "mention") {
        const label = mentionText(n as DocNode);
        const attrs = isRec(n.attrs) ? n.attrs : {};
        if (/[\r\n]/.test(label)) {
          // a label with a line break has no spelling (class 7): its text is written as plain text, a line per break
          `@${label}`.split(/\r?\n/).forEach((piece, index) => {
            if (index > 0) lines.push([]);
            if (piece !== "") add({ text: piece, bold: false, italic: false, strike: false, code: false });
          });
        } else if (label) {
          add({ text: `@${label}`, bold: false, italic: false, strike: false, code: false, mention: { kind: str(attrs.kind) ?? "user", id: str(attrs.id), label } });
        }
      } else if (Array.isArray(n.content)) {
        visit(n.content, depth + 1);
      }
    }
  };
  visit(nodes, 0);
  return lines;
}

/** The fence for a code span the parser reads back exactly, or null. */
function fenceFor(text: string): string | null {
  if (text === "" || text.startsWith("`") || text.endsWith("`")) return null;
  const runs = new Set<number>();
  for (const m of text.matchAll(/`+/g)) runs.add(m[0].length);
  for (const n of [1, 2]) if (!runs.has(n)) return "`".repeat(n);
  return null;
}

const LINK_TARGET = /^[^\s()]+$/;

function spellableHref(href: string, text: string): boolean {
  return SAFE_TARGET.test(href) && LINK_TARGET.test(href) && !/[[\]]/.test(text);
}

/** Drops the link of every run whose target or text cannot be written. */
function fixLinks(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  let i = 0;
  while (i < segs.length) {
    const href = (segs[i] as Seg).href;
    let j = i + 1;
    while (j < segs.length && (segs[j] as Seg).href === href) j++;
    const run = segs.slice(i, j);
    const ok = href === undefined || spellableHref(href, run.map((s) => s.text).join(""));
    for (const s of run) {
      if (ok || href === undefined) out.push(s);
      else {
        const { href: _dropped, ...rest } = s;
        out.push(rest);
      }
    }
    i = j;
  }
  return out;
}

const MENTION_KINDS: ReadonlySet<string> = new Set(["page", "task", "user"]);
const MENTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether a mention has a spelling: a known kind, a plain id and a label without brackets or line breaks. */
function spellableMention(m: MentionSeg): boolean {
  return MENTION_KINDS.has(m.kind) && m.id !== undefined && MENTION_ID.test(m.id) && !/[[\]\r\n]/.test(m.label);
}

/** Turns every mention that cannot be spelled into the plain text "@label" (its seg already holds that text). */
function fixMentions(segs: Seg[]): Seg[] {
  return segs.map((s) => {
    if (!s.mention || spellableMention(s.mention)) return s;
    const { mention: _dropped, ...rest } = s;
    return rest;
  });
}

const riskyHref = (href: string | undefined): boolean => href !== undefined && /[*_]|~~/.test(href);

/**
 * Moves the whitespace at the edges of every run of `key` out of the mark. A run
 * ends where a link whose target holds a star or underscore (every link when
 * `allRisky`) starts or ends: that link is written outside bold and italic so
 * no closer search reads into its target, which cuts the run there.
 */
function trimRuns(segs: Seg[], key: "bold" | "italic" | "strike", allRisky: boolean): Seg[] {
  const risky = (href: string | undefined) => href !== undefined && (allRisky || riskyHref(href));
  const breaks = (a: Seg, b: Seg) => (risky(a.href) || risky(b.href)) && a.href !== b.href;
  const out: Seg[] = [];
  let i = 0;
  while (i < segs.length) {
    if (!(segs[i] as Seg)[key]) {
      out.push(segs[i] as Seg);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < segs.length && (segs[j] as Seg)[key] && !breaks(segs[j - 1] as Seg, segs[j] as Seg)) j++;
    const run = segs.slice(i, j).map((s) => ({ ...s }));
    const lead: Seg[] = [];
    const trail: Seg[] = [];
    while (run.length > 0) {
      const first = run[0] as Seg;
      const m = /^\s+/.exec(first.text);
      if (!m) break;
      lead.push({ ...first, text: m[0], [key]: false });
      if (m[0].length === first.text.length) run.shift();
      else {
        first.text = first.text.slice(m[0].length);
        break;
      }
    }
    while (run.length > 0) {
      const last = run[run.length - 1] as Seg;
      const m = /\s+$/.exec(last.text);
      if (!m) break;
      trail.unshift({ ...last, text: m[0], [key]: false });
      if (m[0].length === last.text.length) run.pop();
      else {
        last.text = last.text.slice(0, -m[0].length);
        break;
      }
    }
    for (const part of [lead, run, trail]) pushAll(out, part);
    i = j;
  }
  return out;
}

/** What can be written: links, code, bold and italic runs that have a spelling. */
function sanitize(input: Seg[], allRisky: boolean): Seg[] {
  let segs = fixMentions(fixLinks(mergeSegs(input)));
  segs = mergeSegs(segs).map((s) => (s.code && fenceFor(s.text) === null ? { ...s, code: false } : s));
  segs = trimRuns(trimRuns(trimRuns(mergeSegs(segs), "bold", allRisky), "italic", allRisky), "strike", allRisky);
  return mergeSegs(segs);
}

function nodesOf(segs: Seg[]): DocNode[] {
  return segs.map((s) => {
    if (s.mention) return { type: "mention", attrs: { kind: s.mention.kind, id: s.mention.id as string, label: s.mention.label } };
    const marks: Mark[] = [];
    if (s.code) marks.push({ type: "code" });
    else {
      // The order the document schema keeps marks in.
      if (s.href !== undefined) marks.push({ type: "link", attrs: { href: s.href } });
      if (s.bold) marks.push({ type: "bold" });
      if (s.italic) marks.push({ type: "italic" });
      if (s.strike) marks.push({ type: "strike" });
    }
    return marks.length > 0 ? { type: "text", text: s.text, marks } : { type: "text", text: s.text };
  });
}

type Tok =
  | { k: "text"; raw: string }
  | { k: "mark"; s: string }
  | { k: "code"; fence: string; raw: string }
  | { k: "i"; id: number; open: boolean; from: number; to: number };

/**
 * Tokens for segs[from, to): at each position the mark that spans the longest
 * run wraps it (link, then bold, then italic on a tie); a link whose target
 * holds a star or underscore always goes outermost, so no other mark's closer
 * search can run into its target.
 */
type Plan = { allRisky: boolean; italicFirst: boolean; marker: "auto" | "star" | "underscore" };

type Avail = { link: boolean; bold: boolean; italic: boolean; strike: boolean };

function emit(segs: Seg[], from: number, to: number, avail: Avail, plan: Plan, out: Tok[], ids: { n: number }): void {
  const { allRisky } = plan;
  let i = from;
  while (i < to) {
    const seg = segs[i] as Seg;
    if (seg.mention && seg.mention.id !== undefined) {
      out.push({ k: "mark", s: `[@${seg.mention.label}](mention:${seg.mention.kind}:${seg.mention.id})` });
      i++;
      continue;
    }
    if (seg.code) {
      out.push({ k: "code", fence: fenceFor(seg.text) ?? "`", raw: seg.text });
      i++;
      continue;
    }
    const cut = (end: number): number => {
      if (!avail.link) return end;
      for (let k = i + 1; k < end; k++) if ((segs[k] as Seg).href !== undefined && (allRisky || riskyHref((segs[k] as Seg).href))) return k;
      return end;
    };
    const runEnd = (has: (s: Seg) => boolean): number => {
      let j = i + 1;
      while (j < to && has(segs[j] as Seg) && !(segs[j] as Seg).code && !(segs[j] as Seg).mention) j++;
      return j;
    };
    const href = seg.href;
    const linkEnd = avail.link && href !== undefined ? runEnd((s) => s.href === href) : i;
    const boldEnd = avail.bold && seg.bold ? cut(runEnd((s) => s.bold)) : i;
    const italicEnd = avail.italic && seg.italic ? cut(runEnd((s) => s.italic)) : i;
    const strikeEnd = avail.strike && seg.strike ? cut(runEnd((s) => s.strike)) : i;

    let choice: "link" | "bold" | "italic" | "strike" | null = null;
    if (linkEnd > i && (allRisky || riskyHref(href))) choice = "link";
    else {
      let best = i;
      const order = plan.italicFirst
        ? ([["link", linkEnd], ["italic", italicEnd], ["bold", boldEnd], ["strike", strikeEnd]] as const)
        : ([["link", linkEnd], ["bold", boldEnd], ["strike", strikeEnd], ["italic", italicEnd]] as const);
      for (const [name, end] of order) {
        if (end > best) {
          best = end;
          choice = name;
        }
      }
    }
    if (choice === null) {
      out.push({ k: "text", raw: seg.text });
      i++;
    } else if (choice === "link") {
      out.push({ k: "mark", s: "[" });
      emit(segs, i, linkEnd, { ...avail, link: false }, plan, out, ids);
      out.push({ k: "mark", s: `](${href})` });
      i = linkEnd;
    } else if (choice === "bold") {
      out.push({ k: "mark", s: "**" });
      emit(segs, i, boldEnd, { ...avail, bold: false }, plan, out, ids);
      out.push({ k: "mark", s: "**" });
      i = boldEnd;
    } else if (choice === "strike") {
      out.push({ k: "mark", s: "~~" });
      emit(segs, i, strikeEnd, { ...avail, strike: false }, plan, out, ids);
      out.push({ k: "mark", s: "~~" });
      i = strikeEnd;
    } else {
      const id = ids.n++;
      out.push({ k: "i", id, open: true, from: i, to: italicEnd });
      emit(segs, i, italicEnd, { ...avail, italic: false }, plan, out, ids);
      out.push({ k: "i", id, open: false, from: i, to: italicEnd });
      i = italicEnd;
    }
  }
}

const isSpaceish = (c: string | undefined): boolean => c === undefined || /\s/.test(c);
const isAlnum = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
/** A character the parser consumes after a backslash. */
const ESCAPABLE = "\\*_`[]~";

/**
 * Text with every character escaped that the parser would read as formatting.
 * `prev` and `next` are the characters around the text in the written line
 * (undefined at the line's ends); `paranoid` escapes every marker character.
 *
 *  - `\` before a marker character (also the first character of what follows the text, which may itself be escaped), is doubled;
 *  - a run of `*` or `_` stays literal only when it cannot open or close emphasis:
 *    one or two of them with whitespace on both sides, or one between letters or digits;
 *  - a backtick is always escaped; `[` only when the line holds `](`; `]` never.
 */
function escapeInline(raw: string, prev: string | undefined, next: string | undefined, linkSyntax: boolean, paranoid: boolean): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (ch === "\\") {
      const after = i + 1 < raw.length ? raw[i + 1] : next;
      out += paranoid || (after !== undefined && ESCAPABLE.includes(after)) ? "\\\\" : "\\";
    } else if (ch === "*" || ch === "_") {
      let end = i;
      while (raw[end + 1] === ch) end++;
      const m = end - i + 1;
      const p = i > 0 ? raw[i - 1] : prev;
      const q = end + 1 < raw.length ? raw[end + 1] : next;
      const inert = !paranoid && ((m <= 2 && isSpaceish(p) && isSpaceish(q)) || (m === 1 && isAlnum(p) && isAlnum(q)));
      out += inert ? raw.slice(i, end + 1) : `\\${ch}`.repeat(m);
      i = end;
    } else if (ch === "~") {
      let end = i;
      while (raw[end + 1] === "~") end++;
      const m = end - i + 1;
      const p = i > 0 ? raw[i - 1] : prev;
      const q = end + 1 < raw.length ? raw[end + 1] : next;
      // a single tilde is inert unless a tilde touches it (a strike marker next to the text); two with whitespace on both sides cannot open or close
      const inert = !paranoid && ((m === 1 && p !== "~" && q !== "~") || (m === 2 && isSpaceish(p) && isSpaceish(q)));
      out += inert ? raw.slice(i, end + 1) : "\\~".repeat(m);
      i = end;
    } else if (ch === "`") {
      out += "\\`";
    } else if (ch === "[") {
      out += linkSyntax || paranoid ? "\\[" : "[";
    } else if (ch === "]") {
      out += paranoid ? "\\]" : "]";
    } else {
      out += ch;
    }
  }
  return out;
}

const firstChar = (t: Tok | undefined): string | undefined => {
  if (!t) return undefined;
  if (t.k === "text") return t.raw[0];
  if (t.k === "mark") return t.s[0];
  if (t.k === "code") return t.fence[0];
  return "*";
};
const lastChar = (t: Tok | undefined): string | undefined => {
  if (!t) return undefined;
  if (t.k === "text") return t.raw[t.raw.length - 1];
  if (t.k === "mark") return t.s[t.s.length - 1];
  if (t.k === "code") return t.fence[t.fence.length - 1];
  return "*";
};

/** The written line, and the italic runs that cannot be written because a letter or digit touches them. */
function build(segs: Seg[], plan: Plan, linkSyntax: boolean): { md: string; drops: Array<[number, number]> } {
  const toks: Tok[] = [];
  emit(segs, 0, segs.length, { link: true, bold: true, italic: true, strike: true }, plan, toks, { n: 0 });

  // Output of every token except the italic markers, which are chosen last.
  const pieces: string[] = toks.map((t, idx) => {
    if (t.k === "text") return escapeInline(t.raw, lastChar(toks[idx - 1]), firstChar(toks[idx + 1]), linkSyntax, false);
    if (t.k === "mark") return t.s;
    if (t.k === "code") return `${t.fence}${t.raw}${t.fence}`;
    return "";
  });
  const outChar = (idx: number, atEnd: boolean): string | undefined => {
    const t = toks[idx];
    if (!t) return undefined;
    if (t.k === "i") return "*";
    const s = pieces[idx] as string;
    return atEnd ? s[s.length - 1] : s[0];
  };

  const drops: Array<[number, number]> = [];
  const seen = new Set<number>();
  toks.forEach((t, idx) => {
    if (t.k !== "i") return;
    const before = outChar(idx - 1, true);
    const after = outChar(idx + 1, false);
    if (t.open ? isAlnum(before) : isAlnum(after)) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        drops.push([t.from, t.to]);
      }
    }
  });
  if (drops.length > 0) return { md: "", drops };

  // Italic marker. Auto: `*`, unless a star touches the run or ends the text inside it; then `_`
  // (unless that ends the text inside the run or follows it); neither: `*`, and the check decides.
  const marker = new Map<number, string>();
  const closeAt = new Map<number, number>();
  toks.forEach((t, idx) => {
    if (t.k === "i" && !t.open) closeAt.set(t.id, idx);
  });
  toks.forEach((t, idx) => {
    if (t.k !== "i" || marker.has(t.id)) return;
    if (plan.marker !== "auto") {
      marker.set(t.id, plan.marker === "star" ? "*" : "_");
      return;
    }
    const closeIdx = closeAt.get(t.id) ?? idx;
    const beforeOpen = outChar(idx - 1, true);
    const insideFirst = outChar(idx + 1, false);
    const insideLast = outChar(closeIdx - 1, true);
    const afterClose = outChar(closeIdx + 1, false);
    const starOk = ![beforeOpen, insideFirst, insideLast, afterClose].includes("*");
    const underscoreOk = ![insideFirst, insideLast, afterClose].includes("_");
    marker.set(t.id, starOk || !underscoreOk ? "*" : "_");
  });
  toks.forEach((t, idx) => {
    if (t.k === "i") pieces[idx] = marker.get(t.id) ?? "*";
  });
  return { md: pieces.join(""), drops };
}

function sameNodes(a: DocNode[], b: DocNode[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Escaped plain text; the minimal escapes first and, if the parser does not give the text back exactly, every marker character. */
function plainLine(text: string, linkSyntax = text.includes("](")): string {
  if (text === "") return "";
  const minimal = escapeInline(text, undefined, undefined, linkSyntax, false);
  const back = parseInlineMarkdown(minimal);
  if (back.length === 1 && back[0]?.type === "text" && back[0].text === text && !back[0].marks) return minimal;
  return escapeInline(text, undefined, undefined, true, true);
}

const PLANS: Plan[] = [];
for (const marker of ["auto", "star", "underscore"] as const) {
  for (const italicFirst of [false, true]) {
    for (const allRisky of [false, true]) PLANS.push({ allRisky, italicFirst, marker });
  }
}

type Give = { italic: boolean; bold: boolean; strike: boolean; link: boolean; mention: boolean };

/** Marks given up, in order, when no plan spells the line: italic, strike, bold, those three, links as well, mentions last. */
const GIVE_UP: Give[] = [
  { italic: false, bold: false, strike: false, link: false, mention: false },
  { italic: true, bold: false, strike: false, link: false, mention: false },
  { italic: false, bold: false, strike: true, link: false, mention: false },
  { italic: false, bold: true, strike: false, link: false, mention: false },
  { italic: true, bold: true, strike: true, link: false, mention: false },
  { italic: true, bold: true, strike: true, link: true, mention: false },
  { italic: true, bold: true, strike: true, link: true, mention: true },
];

const hasMark = (s: Seg): boolean => s.bold || s.italic || s.strike || s.code || s.href !== undefined || s.mention !== undefined;

/**
 * A line is written in independent chunks, so that an unspellable spot costs
 * only its own chunk and the whole line is never rebuilt and re-parsed once per
 * fallback. A chunk ends right after a whitespace character that sits in plain
 * text (no mark, link or mention): no run of any mark can span that character,
 * every literal marker the writer leaves unescaped is inert next to
 * whitespace, and `escapeInline` and the italic check treat whitespace and the
 * start of a chunk alike. So the parser reads the chunks one after the other
 * exactly as it reads each alone. Each plain segment gives up to three pieces:
 * up to its first whitespace (closing the chunk before), the text between its
 * first and last whitespace (a chunk of its own), and the rest (opening the next).
 */
function chunksOf(segs: Seg[]): Seg[][] {
  const chunks: Seg[][] = [];
  let cur: Seg[] = [];
  const close = () => {
    if (cur.length > 0) chunks.push(cur);
    cur = [];
  };
  for (const seg of segs) {
    const first = hasMark(seg) ? -1 : seg.text.search(/\s/);
    if (first < 0) {
      cur.push(seg);
      continue;
    }
    let last = first;
    for (let k = seg.text.length - 1; k > first; k--) {
      if (/\s/.test(seg.text[k] as string)) {
        last = k;
        break;
      }
    }
    cur.push({ ...seg, text: seg.text.slice(0, first + 1) });
    close();
    if (last > first) chunks.push([{ ...seg, text: seg.text.slice(first + 1, last + 1) }]);
    const rest = seg.text.slice(last + 1);
    if (rest !== "") cur.push({ ...seg, text: rest });
  }
  close();
  return chunks;
}

/** Work a chunk may spend on fallbacks, in characters built and parsed; a longer chunk gets fewer attempts, the last one is plain text. */
const CHUNK_WORK = 300_000;
const MAX_DROP_ROUNDS = 8;

type Written = { md: string; nodes: DocNode[] };

/**
 * One chunk, written with the first plan and nothing given up; not checked.
 * Null when the italic runs that touch a letter or digit do not settle in a few rounds.
 */
function writeChunkFirst(input: Seg[], linkSyntax: boolean): Written | null {
  const plainText = mergeSegs(input).map((s) => s.text).join("");
  if (!input.some(hasMark)) return { md: plainLine(plainText, linkSyntax), nodes: plainText === "" ? [] : [{ type: "text", text: plainText }] };
  const plan = PLANS[0] as Plan;
  const clean = sanitize(input, plan.allRisky);
  if (clean.length === 0) return { md: "", nodes: [] };
  let cur = clean.map((s) => ({ ...s }));
  for (let round = 0; round < MAX_DROP_ROUNDS; round++) {
    const built = build(cur, plan, linkSyntax);
    if (built.drops.length === 0) return { md: built.md, nodes: nodesOf(cur) };
    for (const [from, to] of built.drops) for (let k = from; k < to; k++) (cur[k] as Seg).italic = false;
    cur = mergeSegs(cur);
  }
  return null;
}

/** One chunk: the first (give-up, plan) that the parser reads back as intended, else its text with no marks. */
function writeChunk(input: Seg[], linkSyntax: boolean): Written {
  const plainText = mergeSegs(input).map((s) => s.text).join("");
  const plain = (): Written => ({ md: plainLine(plainText, linkSyntax), nodes: plainText === "" ? [] : [{ type: "text", text: plainText }] });
  if (!input.some(hasMark)) return plain();
  let attempts = Math.max(1, Math.floor(CHUNK_WORK / Math.max(plainText.length, 1)));
  for (const give of GIVE_UP) {
    const reduced = input.map((s) => {
      const { mention, ...rest } = s;
      return { ...rest, italic: s.italic && !give.italic, bold: s.bold && !give.bold, strike: s.strike && !give.strike, ...(give.link ? { href: undefined } : {}), ...(mention && !give.mention ? { mention } : {}) };
    });
    for (const plan of PLANS) {
      const clean = sanitize(reduced, plan.allRisky);
      if (clean.length === 0) return { md: "", nodes: [] };
      let cur = clean.map((s) => ({ ...s }));
      for (let round = 0; round < MAX_DROP_ROUNDS; round++) {
        if (attempts-- <= 0) return plain();
        const built = build(cur, plan, linkSyntax);
        if (built.drops.length > 0) {
          for (const [from, to] of built.drops) for (let k = from; k < to; k++) (cur[k] as Seg).italic = false;
          cur = mergeSegs(cur);
          continue;
        }
        const nodes = nodesOf(cur);
        if (sameNodes(parseInlineMarkdown(built.md), mergeNodes(nodes))) return { md: built.md, nodes };
        break;
      }
    }
  }
  return plain();
}

/** Adjacent text nodes with the same marks merged, as the parser returns them. */
function mergeNodes(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  for (const n of nodes) {
    const last = out[out.length - 1];
    if (last && last.type === "text" && n.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) {
      out[out.length - 1] = { ...last, text: `${last.text ?? ""}${n.text ?? ""}` };
    } else {
      out.push(n);
    }
  }
  return out;
}

function writeLine(input: Seg[]): string {
  const segs = mergeSegs(input);
  const plainText = segs.map((s) => s.text).join("");
  // `[` is escaped everywhere on a line that holds `](` anywhere, so a bracket in one chunk cannot pair with a link tail in another.
  const linkSyntax = segs.some((s) => !s.code && s.text.includes("]("));
  if (!segs.some(hasMark)) return plainLine(plainText, linkSyntax);
  const chunks = chunksOf(segs);
  const joined = (parts: Written[]) => parts.map((p) => p.md).join("");
  const isRead = (parts: Written[]) => sameNodes(parseInlineMarkdown(joined(parts)), mergeNodes(parts.flatMap((p) => p.nodes)));
  // Fast pass: every chunk with the first plan, the whole line checked once. Most lines are spellable and end here.
  const first: Written[] = [];
  for (const chunk of chunks) {
    const written = writeChunkFirst(chunk, linkSyntax);
    if (written === null) break;
    first.push(written);
  }
  if (first.length === chunks.length && isRead(first)) return joined(first);
  // Some chunk has no such spelling: check and, where needed, simplify each chunk alone.
  const parts = chunks.map((chunk) => writeChunk(chunk, linkSyntax));
  // Safety net: the chunks were each checked alone; check the line once. A failure is not expected; the text is kept, the marks given up.
  return isRead(parts) ? joined(parts) : plainLine(plainText, linkSyntax);
}

/**
 * Inline Markdown for inline document nodes, one line per hard break joined
 * by "\n". `parseInlineMarkdown(inlineToMarkdown(nodes))` gives back the nodes
 * (adjacent text with the same marks merged) except for the classes listed
 * above, which keep the text and lose a mark.
 */
export function inlineToMarkdown(nodes: DocNode[]): string {
  return inlineToMarkdownLines(nodes).join("\n");
}

/** The same Markdown as `inlineToMarkdown`, one string per line (a hard break starts a new line). */
export function inlineToMarkdownLines(nodes: DocNode[]): string[] {
  return toLines(nodes).map(writeLine);
}

