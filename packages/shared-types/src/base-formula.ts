/**
 * Inline formula evaluator for base-table formula fields.
 *
 * Grammar (informal):
 *   expr      := compare ( ("&"|"+") compare )*
 *   compare   := sum ( ("=" | "<>" | "!=" | "<" | "<=" | ">" | ">=") sum )*
 *   sum       := product ( ("+"|"-") product )*
 *   product   := unary ( ("*"|"/"|"%") unary )*
 *   unary     := ("-"|"+") unary | primary
 *   primary   := number | string | "TRUE" | "FALSE" | "NULL"
 *              | "{" field-name "}" | "@" field-id
 *              | ident "(" args? ")"
 *              | "(" expr ")"
 *   args      := expr ("," expr)*
 *
 * References use Airtable-style {Field Name} OR @<fieldId>. Field names are
 * matched case-insensitively against the live field set passed to evaluate().
 *
 * Output is one of: number | string | boolean | null. Date-typed function
 * results are returned as ISO strings so downstream rendering and JSON
 * serialisation stay simple.
 */

export type FormulaContext = {
  /** Live field metadata keyed by field id. Used to resolve {Name} references. */
  fields: Array<{ id: string; name: string; type: string }>;
  /** Current row's values keyed by field id. */
  values: Record<string, unknown>;
};

export type FormulaResult = number | string | boolean | null;

// ─── Tokeniser ────────────────────────────────────────────────

type Tok =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "ref-name"; value: string }
  | { kind: "ref-id"; value: string }
  | { kind: "op"; value: string }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" }
  | { kind: "eof" };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
    if (c === "(") { out.push({ kind: "lparen" }); i++; continue; }
    if (c === ")") { out.push({ kind: "rparen" }); i++; continue; }
    if (c === ",") { out.push({ kind: "comma" }); i++; continue; }
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      let s = "";
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < src.length) {
          s += src[i + 1];
          i += 2;
        } else {
          s += src[i];
          i++;
        }
      }
      if (src[i] !== quote) throw new Error("Unterminated string literal");
      i++;
      out.push({ kind: "str", value: s });
      continue;
    }
    if (c === "{") {
      i++;
      let name = "";
      while (i < src.length && src[i] !== "}") { name += src[i]; i++; }
      if (src[i] !== "}") throw new Error("Unterminated {field reference}");
      i++;
      out.push({ kind: "ref-name", value: name.trim() });
      continue;
    }
    if (c === "@") {
      i++;
      let id = "";
      while (i < src.length && /[A-Za-z0-9_-]/.test(src[i]!)) { id += src[i]; i++; }
      if (!id) throw new Error("Empty @field id reference");
      out.push({ kind: "ref-id", value: id });
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      let n = "";
      while (i < src.length && /[0-9.]/.test(src[i]!)) { n += src[i]; i++; }
      const val = Number(n);
      if (Number.isNaN(val)) throw new Error(`Invalid number: ${n}`);
      out.push({ kind: "num", value: val });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let id = "";
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i]!)) { id += src[i]; i++; }
      out.push({ kind: "ident", value: id });
      continue;
    }
    // Two-char operators
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>" || two === "!=" || two === "==") {
      out.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%=<>&".includes(c)) {
      out.push({ kind: "op", value: c });
      i++;
      continue;
    }
    throw new Error(`Unexpected character: ${JSON.stringify(c)} at ${i}`);
  }
  out.push({ kind: "eof" });
  return out;
}

// ─── AST ──────────────────────────────────────────────────────

type Ast =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "null" }
  | { t: "ref-name"; name: string }
  | { t: "ref-id"; id: string }
  | { t: "call"; name: string; args: Ast[] }
  | { t: "binop"; op: string; l: Ast; r: Ast }
  | { t: "unaryop"; op: string; v: Ast };

// ─── Parser ───────────────────────────────────────────────────

class Parser {
  private i = 0;
  constructor(private toks: Tok[]) {}

  private peek(): Tok { return this.toks[this.i]!; }
  private eat(): Tok { return this.toks[this.i++]!; }
  private expect(kind: Tok["kind"]): Tok {
    const t = this.eat();
    if (t.kind !== kind) throw new Error(`Expected ${kind}, got ${t.kind}`);
    return t;
  }
  private matchOp(...values: string[]): string | null {
    const t = this.peek();
    if (t.kind !== "op") return null;
    if (!values.includes(t.value)) return null;
    return (this.eat() as { kind: "op"; value: string }).value;
  }

  parse(): Ast {
    const expr = this.parseExpr();
    if (this.peek().kind !== "eof") throw new Error("Unexpected trailing input");
    return expr;
  }

  // Lowest precedence: string concat `&` and comparison ops.
  parseExpr(): Ast { return this.parseConcat(); }

  parseConcat(): Ast {
    let l = this.parseCompare();
    while (true) {
      const op = this.matchOp("&");
      if (!op) break;
      const r = this.parseCompare();
      l = { t: "binop", op, l, r };
    }
    return l;
  }

  parseCompare(): Ast {
    let l = this.parseSum();
    while (true) {
      const op = this.matchOp("=", "<>", "!=", "==", "<", "<=", ">", ">=");
      if (!op) break;
      const r = this.parseSum();
      l = { t: "binop", op, l, r };
    }
    return l;
  }

  parseSum(): Ast {
    let l = this.parseProduct();
    while (true) {
      const op = this.matchOp("+", "-");
      if (!op) break;
      const r = this.parseProduct();
      l = { t: "binop", op, l, r };
    }
    return l;
  }

  parseProduct(): Ast {
    let l = this.parseUnary();
    while (true) {
      const op = this.matchOp("*", "/", "%");
      if (!op) break;
      const r = this.parseUnary();
      l = { t: "binop", op, l, r };
    }
    return l;
  }

  parseUnary(): Ast {
    const op = this.matchOp("-", "+");
    if (op) return { t: "unaryop", op, v: this.parseUnary() };
    return this.parsePrimary();
  }

  parsePrimary(): Ast {
    const t = this.peek();
    if (t.kind === "num") { this.eat(); return { t: "num", v: t.value }; }
    if (t.kind === "str") { this.eat(); return { t: "str", v: t.value }; }
    if (t.kind === "ref-name") { this.eat(); return { t: "ref-name", name: t.value }; }
    if (t.kind === "ref-id") { this.eat(); return { t: "ref-id", id: t.value }; }
    if (t.kind === "lparen") {
      this.eat();
      const e = this.parseExpr();
      this.expect("rparen");
      return e;
    }
    if (t.kind === "ident") {
      this.eat();
      const upper = t.value.toUpperCase();
      if (upper === "TRUE") return { t: "bool", v: true };
      if (upper === "FALSE") return { t: "bool", v: false };
      if (upper === "NULL") return { t: "null" };
      // Function call: identifier must be followed by "("
      if (this.peek().kind === "lparen") {
        this.eat();
        const args: Ast[] = [];
        if (this.peek().kind !== "rparen") {
          args.push(this.parseExpr());
          while (this.peek().kind === "comma") { this.eat(); args.push(this.parseExpr()); }
        }
        this.expect("rparen");
        return { t: "call", name: upper, args };
      }
      // Bare ident with no parens — treat as zero-arg func (e.g. TODAY)
      return { t: "call", name: upper, args: [] };
    }
    throw new Error(`Unexpected token at primary: ${t.kind}`);
  }
}

// ─── Coercion helpers ─────────────────────────────────────────

function toNumber(v: unknown): number {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isNaN(n) ? 0 : n;
  }
  return 0;
}

function toStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function toBool(v: unknown): boolean {
  if (v === null || v === undefined || v === "" || v === 0 || v === false) return false;
  return true;
}

function isDateLike(v: unknown): v is string {
  if (typeof v !== "string") return false;
  // ISO-ish: yyyy-mm-dd or with time.
  return /^\d{4}-\d{2}-\d{2}/.test(v);
}

function parseDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === "string" && isDateLike(v)) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

// ─── Function catalogue ───────────────────────────────────────

type Fn = (args: FormulaResult[]) => FormulaResult;

const FUNCTIONS: Record<string, Fn> = {
  // Numeric
  SUM:   (a) => a.reduce<number>((acc, v) => acc + toNumber(v), 0),
  AVG:   (a) => a.length === 0 ? 0 : a.reduce<number>((acc, v) => acc + toNumber(v), 0) / a.length,
  AVERAGE: (a) => FUNCTIONS["AVG"]!(a),
  MIN:   (a) => a.length === 0 ? null : Math.min(...a.map(toNumber)),
  MAX:   (a) => a.length === 0 ? null : Math.max(...a.map(toNumber)),
  ABS:   (a) => Math.abs(toNumber(a[0])),
  ROUND: (a) => {
    const n = toNumber(a[0]);
    const d = a[1] === undefined ? 0 : Math.trunc(toNumber(a[1]));
    const f = Math.pow(10, d);
    return Math.round(n * f) / f;
  },
  FLOOR:   (a) => Math.floor(toNumber(a[0])),
  CEILING: (a) => Math.ceil(toNumber(a[0])),
  CEIL:    (a) => Math.ceil(toNumber(a[0])),
  // Logical
  IF:    (a) => toBool(a[0]) ? (a[1] ?? null) : (a[2] ?? null),
  AND:   (a) => a.every(toBool),
  OR:    (a) => a.some(toBool),
  NOT:   (a) => !toBool(a[0]),
  // String
  CONCAT: (a) => a.map(toStr).join(""),
  UPPER:  (a) => toStr(a[0]).toUpperCase(),
  LOWER:  (a) => toStr(a[0]).toLowerCase(),
  LEN:    (a) => toStr(a[0]).length,
  LENGTH: (a) => toStr(a[0]).length,
  TRIM:   (a) => toStr(a[0]).trim(),
  LEFT:   (a) => toStr(a[0]).slice(0, Math.max(0, Math.trunc(toNumber(a[1])))),
  RIGHT:  (a) => {
    const s = toStr(a[0]);
    const n = Math.max(0, Math.trunc(toNumber(a[1])));
    return n === 0 ? "" : s.slice(-n);
  },
  REPLACE: (a) => toStr(a[0]).split(toStr(a[1])).join(toStr(a[2])),
  // Coercion
  NUMBER: (a) => toNumber(a[0]),
  TEXT:   (a) => toStr(a[0]),
  BOOL:   (a) => toBool(a[0]),
  // Date
  TODAY: () => new Date().toISOString().slice(0, 10),
  NOW:   () => new Date().toISOString(),
  YEAR:  (a) => { const d = parseDate(a[0]); return d ? d.getUTCFullYear() : null; },
  MONTH: (a) => { const d = parseDate(a[0]); return d ? d.getUTCMonth() + 1 : null; },
  DAY:   (a) => { const d = parseDate(a[0]); return d ? d.getUTCDate() : null; },
  DAYS:  (a) => {
    const a0 = parseDate(a[0]); const a1 = parseDate(a[1]);
    if (!a0 || !a1) return null;
    return Math.round((a0.getTime() - a1.getTime()) / 86_400_000);
  },
  // Null-handling
  ISBLANK: (a) => a[0] === null || a[0] === undefined || a[0] === "",
  ISEMPTY: (a) => a[0] === null || a[0] === undefined || a[0] === "",
  COALESCE: (a) => {
    for (const v of a) {
      if (v !== null && v !== undefined && v !== "") return v;
    }
    return null;
  },
};

// ─── Evaluator ────────────────────────────────────────────────

function resolveRef(ctx: FormulaContext, ref: { t: "ref-name"; name: string } | { t: "ref-id"; id: string }): FormulaResult {
  let fieldId: string | undefined;
  if (ref.t === "ref-id") fieldId = ref.id;
  else {
    const lower = ref.name.toLowerCase();
    const f = ctx.fields.find((x) => x.name.toLowerCase() === lower);
    fieldId = f?.id;
  }
  if (!fieldId) return null;
  const v = ctx.values[fieldId];
  if (v === undefined || v === null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  // Arrays / objects: stringify so downstream functions can still operate.
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return null;
}

function evalAst(ast: Ast, ctx: FormulaContext): FormulaResult {
  switch (ast.t) {
    case "num": return ast.v;
    case "str": return ast.v;
    case "bool": return ast.v;
    case "null": return null;
    case "ref-name":
    case "ref-id":
      return resolveRef(ctx, ast);
    case "unaryop": {
      const v = evalAst(ast.v, ctx);
      if (ast.op === "-") return -toNumber(v);
      if (ast.op === "+") return toNumber(v);
      return v;
    }
    case "binop": {
      const l = evalAst(ast.l, ctx);
      const r = evalAst(ast.r, ctx);
      switch (ast.op) {
        case "+": {
          // String concat if either side is a non-numeric string.
          if (typeof l === "string" && !isNumericString(l)) return toStr(l) + toStr(r);
          if (typeof r === "string" && !isNumericString(r)) return toStr(l) + toStr(r);
          return toNumber(l) + toNumber(r);
        }
        case "-": return toNumber(l) - toNumber(r);
        case "*": return toNumber(l) * toNumber(r);
        case "/": {
          const rn = toNumber(r);
          return rn === 0 ? null : toNumber(l) / rn;
        }
        case "%": {
          const rn = toNumber(r);
          return rn === 0 ? null : toNumber(l) % rn;
        }
        case "&": return toStr(l) + toStr(r);
        case "=":
        case "==": return looseEq(l, r);
        case "<>":
        case "!=": return !looseEq(l, r);
        case "<":  return toNumber(l) < toNumber(r);
        case "<=": return toNumber(l) <= toNumber(r);
        case ">":  return toNumber(l) > toNumber(r);
        case ">=": return toNumber(l) >= toNumber(r);
      }
      return null;
    }
    case "call": {
      const fn = FUNCTIONS[ast.name];
      if (!fn) throw new Error(`Unknown function: ${ast.name}`);
      const args = ast.args.map((a) => evalAst(a, ctx));
      return fn(args);
    }
  }
}

function isNumericString(s: string): boolean {
  if (s === "") return false;
  return !Number.isNaN(Number(s));
}

function looseEq(a: FormulaResult, b: FormulaResult): boolean {
  // null/empty-string equivalence.
  const aN = a === null || a === undefined || a === "";
  const bN = b === null || b === undefined || b === "";
  if (aN && bN) return true;
  if (aN || bN) return false;
  if (typeof a === "number" || typeof b === "number") return toNumber(a) === toNumber(b);
  return toStr(a) === toStr(b);
}

// ─── Public API ───────────────────────────────────────────────

const astCache = new Map<string, Ast | Error>();

function compile(expr: string): Ast | Error {
  const cached = astCache.get(expr);
  if (cached) return cached;
  try {
    const trimmed = expr.trim().replace(/^=/, "");
    const tokens = tokenize(trimmed);
    const ast = new Parser(tokens).parse();
    astCache.set(expr, ast);
    return ast;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    astCache.set(expr, err);
    return err;
  }
}

/** Returns `null` if the expression is empty, or `{ error }` if it fails to compile. */
export function validateFormula(expr: string): { ok: true } | { ok: false; error: string } {
  const e = expr.trim();
  if (!e || e === "=") return { ok: false, error: "Formula is empty" };
  const r = compile(e);
  if (r instanceof Error) return { ok: false, error: r.message };
  return { ok: true };
}

export function evaluateFormula(expr: string, ctx: FormulaContext): FormulaResult | { error: string } {
  const e = expr.trim();
  if (!e || e === "=") return null;
  const r = compile(e);
  if (r instanceof Error) return { error: r.message };
  try {
    return evalAst(r, ctx);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Eval failed" };
  }
}

export const FORMULA_FUNCTIONS = Object.keys(FUNCTIONS).sort();
