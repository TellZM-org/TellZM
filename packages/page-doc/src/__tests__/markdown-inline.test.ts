import { describe, expect, it } from "vitest";
import { parseInlineMarkdown } from "../index.js";
import { SAFE_TARGET } from "../markdown-inline.js";
import type { DocNode } from "../index.js";
import { expectInProportion } from "./timing.js";

const t = (text: string, marks?: DocNode["marks"]): DocNode => (marks ? { type: "text", text, marks } : { type: "text", text });
const bold = [{ type: "bold" }];
const strike = [{ type: "strike" }];
const mention = (kind: string, id: string, label: string): DocNode => ({ type: "mention", attrs: { kind, id, label } });

/** The characters of the nodes, a hard break as "\n". */
function textOf(nodes: DocNode[]): string {
  return nodes.map((n) => (n.type === "hardBreak" ? "\n" : (n.text ?? ""))).join("");
}

describe("a backslash before a marker character is consumed and the character is literal", () => {
  it("*x\\*[a]: the escaped star does not close the italic and loses its backslash", () => {
    expect(parseInlineMarkdown("*x\\*[a]")).toEqual([t("*x*[a]")]);
  });

  it("**a\\** b**: the escaped stars do not close the bold", () => {
    expect(parseInlineMarkdown("**a\\** b**")).toEqual([t("a** b", bold)]);
  });

  it("a \\* b: an escaped star is a literal star", () => {
    expect(parseInlineMarkdown("a \\* b")).toEqual([t("a * b")]);
  });

  it("an even run of backslashes does not escape the marker: \\\\* closes, one backslash is left", () => {
    expect(parseInlineMarkdown("*x\\\\*")).toEqual([t("x\\", [{ type: "italic" }])]);
  });

  it("an escaped underscore does not close an italic either", () => {
    expect(parseInlineMarkdown("_x\\_ y")).toEqual([t("_x_ y")]);
  });

  it("consumes the backslash before each of the six marker characters", () => {
    for (const ch of ["*", "_", "`", "[", "]", "\\"]) {
      expect(parseInlineMarkdown(`a\\${ch}b`), ch).toEqual([t(`a${ch}b`)]);
    }
  });

  it("keeps a backslash that is not followed by a marker character, and one at the end", () => {
    expect(parseInlineMarkdown("C:\\dir\\file")).toEqual([t("C:\\dir\\file")]);
    expect(parseInlineMarkdown("end\\")).toEqual([t("end\\")]);
    expect(parseInlineMarkdown("a\\ b")).toEqual([t("a\\ b")]);
  });

  it("an escaped bracket cannot start a link", () => {
    expect(parseInlineMarkdown("\\[a](https://e.test)")).toEqual([t("[a](https://e.test)")]);
  });

  it("an escaped backtick cannot start a code span", () => {
    expect(parseInlineMarkdown("\\`a\\`")).toEqual([t("`a`")]);
  });

  it("reads the escape inside a mark's text too", () => {
    expect(parseInlineMarkdown("**a\\*b**")).toEqual([t("a*b", bold)]);
    expect(parseInlineMarkdown("[a\\\\](https://e.test)")).toEqual([t("a\\", [{ type: "link", attrs: { href: "https://e.test" } }])]);
  });

  it("leaves a code span's characters alone: a backslash inside is literal", () => {
    expect(parseInlineMarkdown("`a\\*b`")).toEqual([t("a\\*b", [{ type: "code" }])]);
  });
});

describe("a backslash before ~ is consumed too (the seventh marker character)", () => {
  it("\\~ is a literal tilde and cannot open or close a strike", () => {
    expect(parseInlineMarkdown("a \\~ b")).toEqual([t("a ~ b")]);
    expect(parseInlineMarkdown("\\~~x~~")).toEqual([t("~~x~~")]);
    expect(parseInlineMarkdown("~~a\\~~ b~~")).toEqual([t("a~~ b", strike)]);
  });
});

describe("strike-through: ~~x~~ with the flanking rules of bold", () => {
  // Production holds no stored text with ~~x~~ or ](mention: (measured), so reading them as marks changes no converted block.
  it("reads ~~x~~ as strike", () => {
    expect(parseInlineMarkdown("a ~~gone~~ b")).toEqual([t("a "), t("gone", strike), t(" b")]);
  });

  it("needs no space just inside the markers; an unmatched opener stays literal", () => {
    expect(parseInlineMarkdown("~~ x~~")).toEqual([t("~~ x~~")]);
    expect(parseInlineMarkdown("~~x ~~")).toEqual([t("~~x ~~")]);
    expect(parseInlineMarkdown("~~x")).toEqual([t("~~x")]);
    expect(parseInlineMarkdown("x~~")).toEqual([t("x~~")]);
    expect(parseInlineMarkdown("a ~ b ~ c")).toEqual([t("a ~ b ~ c")]);
    expect(parseInlineMarkdown("~x~")).toEqual([t("~x~")]);
  });

  it("nests with bold, italic and a link, marks in schema order (link, bold, italic, strike)", () => {
    expect(parseInlineMarkdown("**~~x~~**")).toEqual([t("x", [...bold, ...strike])]);
    expect(parseInlineMarkdown("~~*x*~~")).toEqual([t("x", [{ type: "italic" }, ...strike])]);
    expect(parseInlineMarkdown("[~~x~~](https://e.test)")).toEqual([t("x", [{ type: "link", attrs: { href: "https://e.test" } }, ...strike])]);
    expect(parseInlineMarkdown("~~**a** b~~")).toEqual([t("a", [...bold, ...strike]), t(" b", strike)]);
  });

  it("does not read strike inside strike or inside code", () => {
    expect(parseInlineMarkdown("`~~x~~`")).toEqual([t("~~x~~", [{ type: "code" }])]);
    expect(parseInlineMarkdown("~~a ~~b~~ c~~")).toEqual([t("a ~~b", strike), t(" c~~")]);
  });
});

describe("mention: [@label](mention:kind:id)", () => {
  it("reads the exact form as a mention node, the label without the @", () => {
    expect(parseInlineMarkdown("see [@Plan](mention:page:p1) now")).toEqual([t("see "), mention("page", "p1", "Plan"), t(" now")]);
    expect(parseInlineMarkdown("[@Ana](mention:user:u_1-x)")).toEqual([mention("user", "u_1-x", "Ana")]);
    expect(parseInlineMarkdown("[@T 5](mention:task:" + "a".repeat(64) + ")")).toEqual([mention("task", "a".repeat(64), "T 5")]);
  });

  it("keeps a mention that sits inside bold as a node without the mark", () => {
    expect(parseInlineMarkdown("**a [@P](mention:page:p1)**")).toEqual([t("a ", bold), mention("page", "p1", "P")]);
  });

  it("anything that does not match exactly stays literal text", () => {
    const literal = (s: string) => expect(parseInlineMarkdown(s), s).toEqual([t(s)]);
    literal("[@P](mention:project:p1)");
    literal("[@P](mention:page:)");
    literal("[@P](mention:page:a b)");
    literal("[@P](mention:page:" + "a".repeat(65) + ")");
    literal("[@P](mention:page:a.b)");
    literal("[@](mention:page:p1)");
    literal("[P](mention:page:p1)");
    literal("[@P](mention:Page:p1)");
    literal("[@P](mention:page)");
    literal("[@P] (mention:page:p1)");
    literal("[@P](mention:page:p1 )");
  });

  it("/\\host is not a link target (browsers read it as //host)", () => {
    expect(SAFE_TARGET.test("/\\evil.test")).toBe(false);
    expect(SAFE_TARGET.test("//evil.test")).toBe(true);
    expect(SAFE_TARGET.test("/docs")).toBe(true);
    expect(parseInlineMarkdown("[x](/\\evil.test)")).toEqual([t("[x](/\\evil.test)")]);
  });

  it("mention: is not a link target and does not pass SAFE_TARGET", () => {
    expect(SAFE_TARGET.test("mention:page:p1")).toBe(false);
    expect(parseInlineMarkdown("[x](mention:page:p1)")).toEqual([t("[x](mention:page:p1)")]);
  });

  it("an escaped bracket does not start a mention", () => {
    expect(parseInlineMarkdown("\\[@P](mention:page:p1)")).toEqual([t("[@P](mention:page:p1)")]);
  });
});

describe("only consumed marker characters and escape backslashes are removed", () => {
  // A small deterministic generator (mulberry32) over the characters that matter.
  function rng(seed: number): () => number {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let x = Math.imul(a ^ (a >>> 15), 1 | a);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pieces = ["a", "b", "xy", " ", " ", "*", "**", "_", "`", "[", "]", "(", ")", "\\", "\n", "http://u.test", "[l](http://u.test)", "**b**", "*i*", "\\*", "\\_", "\\**", "*x\\*", "**a\\**", "_x\\_", "~~", "~", "~~s~~", "\\~", "~~a\\~~ b~~"];

  /** The characters the parser consumed, computed from the marks of the nodes it returned. */
  function consumed(nodes: DocNode[]): { exact: number; codeSpans: number } {
    let exact = 0;
    let codeSpans = 0;
    let open: { bold: boolean; italic: boolean; strike: boolean; link?: string } = { bold: false, italic: false, strike: false };
    for (const node of nodes) {
      const marks = node.marks ?? [];
      const hasBold = marks.some((m) => m.type === "bold");
      const hasItalic = marks.some((m) => m.type === "italic");
      const hasStrike = marks.some((m) => m.type === "strike");
      const href = marks.find((m) => m.type === "link")?.attrs?.href;
      const link = typeof href === "string" ? href : undefined;
      if (hasBold && !open.bold) exact += 4;
      if (hasItalic && !open.italic) exact += 2;
      if (hasStrike && !open.strike) exact += 4;
      if (link !== undefined && link !== open.link) exact += 4 + link.length;
      if (marks.some((m) => m.type === "code")) codeSpans += 1;
      open = node.type === "hardBreak" ? { bold: false, italic: false, strike: false } : { bold: hasBold, italic: hasItalic, strike: hasStrike, link };
    }
    return { exact, codeSpans };
  }

  /** How many backslash escapes a string holds at most (a backslash before a marker character, pairs read as one unit). */
  function escapePairs(str: string): number {
    let count = 0;
    for (let i = 0; i < str.length; i++) {
      if (str[i] !== "\\") continue;
      if (str[i + 1] !== undefined && "\\*_`[]~".includes(str[i + 1] as string)) {
        count++;
        i++;
      }
    }
    return count;
  }

  it("the output text is the input minus the markers of the marks it returned and the backslashes of escapes (500 random strings)", () => {
    const next = rng(20261215);
    for (let n = 0; n < 500; n++) {
      const length = 1 + Math.floor(next() * 14);
      // Pieces are joined by "." so two spans never touch: adjacent spans with the same marks are
      // one text node in the output and could not be counted apart.
      const parts: string[] = [];
      for (let i = 0; i < length; i++) parts.push(pieces[Math.floor(next() * pieces.length)] as string);
      const input = parts.join(".");
      const nodes = parseInlineMarkdown(input);
      const output = textOf(nodes);
      const removed = input.length - output.length;
      const { exact, codeSpans } = consumed(nodes);
      // A code span uses one or two backticks on each side.
      // Besides mark markers and code fences, each backslash escape removes its backslash (none more).
      expect(removed, JSON.stringify(input)).toBeGreaterThanOrEqual(exact + 2 * codeSpans);
      expect(removed, JSON.stringify(input)).toBeLessThanOrEqual(exact + 4 * codeSpans + escapePairs(input));
      if (!nodes.some((x) => x.marks)) expect(input.length - output.length, JSON.stringify(input)).toBeLessThanOrEqual(escapePairs(input));
      // The output is the input with characters removed, in order.
      let at = 0;
      for (const ch of output) {
        at = input.indexOf(ch, at);
        expect(at, JSON.stringify(input)).toBeGreaterThanOrEqual(0);
        at += 1;
      }
    }
  });
});

describe("link targets", () => {
  const literal = (s: string) => expect(parseInlineMarkdown(s), s).toEqual([t(s)]);

  it("leaves unsafe or unknown targets as the literal characters", () => {
    literal("[x](javascript:void(0))");
    literal("[x](javascript:alert)");
    literal("[x](JaVaScRiPt:alert)");
    literal("[x](data:text/html,<b>x</b>)");
    literal("[x](vbscript:msgbox)");
    literal("[x]( javascript:alert)");
    literal("[x](ftp://files.test/a)");
    literal("[x](www.example.test)");
    literal("[x](u)");
  });

  it("links the allowed forms, scheme case-insensitive", () => {
    const link = (target: string) => expect(parseInlineMarkdown(`[x](${target})`), target).toEqual([t("x", [{ type: "link", attrs: { href: target } }])]);
    link("http://e.test/a");
    link("https://e.test/a?b=1#c");
    link("HTTPS://E.TEST");
    link("HtTp://e.test");
    link("mailto:a@e.test");
    link("MAILTO:a@e.test");
    link("tel:+15550100");
    link("/docs/page");
    link("./sibling");
    link("../parent");
    link("#section");
  });
});

describe("long inputs stay linear", () => {
  const size = 200_000;
  const repeat = (unit: string, length = size) => unit.repeat(Math.ceil(length / unit.length));

  for (const unit of ["a *b ", "a **b ", "a _b "]) {
    it(`parses 200 KB of ${JSON.stringify(unit)} in time in proportion to the text and returns it unchanged`, () => {
      const input = repeat(unit);
      expectInProportion(unit, (length) => repeat(unit, length), parseInlineMarkdown, size);
      const nodes = parseInlineMarkdown(input);
      expect(textOf(nodes)).toBe(input);
      expect(nodes.some((n) => n.marks)).toBe(false);
    }, 60_000);
  }

  it("parses 200 KB of \"a `b \" in time in proportion; backtick pairs are code spans, every other character is kept", () => {
    const input = repeat("a `b ");
    expectInProportion("backticks", (length) => repeat("a `b ", length), parseInlineMarkdown, size);
    const nodes = parseInlineMarkdown(input);
    const spans = nodes.filter((n) => n.marks?.some((m) => m.type === "code")).length;
    expect(textOf(nodes).length + 2 * spans).toBe(input.length);
  }, 60_000);

  it("parses 200 KB of a lone unmatched backtick run unchanged, in time in proportion", () => {
    const make = (length: number) => `a \`b ${"c ".repeat(length / 2)}`;
    expectInProportion("one backtick", make, parseInlineMarkdown, size);
    expect(textOf(parseInlineMarkdown(make(size)))).toBe(make(size));
  }, 60_000);
});
