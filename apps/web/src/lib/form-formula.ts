/**
 * Tiny safe expression evaluator for form formula fields.
 *
 * Supports: numbers (integer + decimal), `{{var_key}}` references, parentheses,
 * unary minus, and binary `+ - * /`. No identifiers outside `{{}}`, no
 * function calls — anything else is a parse error. Variables resolve from the
 * passed `values` map; missing or non-numeric values become 0.
 *
 * Deliberately narrow so we never need `eval` and the user can't sneak code
 * in via the form schema.
 */

export type EvalResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

type Token =
  | { type: "num"; value: number }
  | { type: "var"; key: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" }
  | { type: "lparen" }
  | { type: "rparen" };

function tokenize(input: string): Token[] | string {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const c = input[i]!;
    if (c === " " || c === "\t" || c === "\n") { i++; continue; }
    if (c === "(") { tokens.push({ type: "lparen" }); i++; continue; }
    if (c === ")") { tokens.push({ type: "rparen" }); i++; continue; }
    if (c === "+" || c === "-" || c === "*" || c === "/") {
      tokens.push({ type: "op", value: c });
      i++; continue;
    }
    if (c === "{" && input[i + 1] === "{") {
      const end = input.indexOf("}}", i + 2);
      if (end < 0) return "Unclosed {{...}}";
      const key = input.slice(i + 2, end).trim();
      if (!key) return "Empty {{}} reference";
      tokens.push({ type: "var", key });
      i = end + 2;
      continue;
    }
    if ((c >= "0" && c <= "9") || c === ".") {
      let j = i;
      while (j < input.length && ((input[j]! >= "0" && input[j]! <= "9") || input[j] === ".")) j++;
      const num = Number(input.slice(i, j));
      if (Number.isNaN(num)) return `Invalid number near '${input.slice(i, j)}'`;
      tokens.push({ type: "num", value: num });
      i = j;
      continue;
    }
    return `Unexpected character '${c}' at ${i}`;
  }
  return tokens;
}

function toNumber(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

// Recursive-descent: expr := term (('+'|'-') term)* ; term := factor (('*'|'/') factor)*
// factor := '-' factor | '(' expr ')' | number | var
export function evalFormula(
  expression: string,
  values: Record<string, unknown>,
): EvalResult {
  const t = tokenize(expression);
  if (typeof t === "string") return { ok: false, error: t };
  let pos = 0;
  const peek = () => t[pos];
  const eat = () => t[pos++];

  function parseExpr(): number | string {
    let left = parseTerm();
    if (typeof left === "string") return left;
    while (true) {
      const p = peek();
      if (!p || p.type !== "op" || (p.value !== "+" && p.value !== "-")) break;
      const op = (eat() as { value: string }).value;
      const right = parseTerm();
      if (typeof right === "string") return right;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }
  function parseTerm(): number | string {
    let left = parseFactor();
    if (typeof left === "string") return left;
    while (true) {
      const p = peek();
      if (!p || p.type !== "op" || (p.value !== "*" && p.value !== "/")) break;
      const op = (eat() as { value: string }).value;
      const right = parseFactor();
      if (typeof right === "string") return right;
      if (op === "/" && right === 0) return "Division by zero";
      left = op === "*" ? left * right : left / right;
    }
    return left;
  }
  function parseFactor(): number | string {
    const tok = peek();
    if (!tok) return "Unexpected end";
    if (tok.type === "op" && tok.value === "-") {
      eat();
      const v = parseFactor();
      if (typeof v === "string") return v;
      return -v;
    }
    if (tok.type === "lparen") {
      eat();
      const v = parseExpr();
      if (typeof v === "string") return v;
      const close = eat();
      if (!close || close.type !== "rparen") return "Missing )";
      return v;
    }
    if (tok.type === "num") { eat(); return tok.value; }
    if (tok.type === "var") { eat(); return toNumber(values[tok.key]); }
    return `Unexpected token: ${JSON.stringify(tok)}`;
  }

  const result = parseExpr();
  if (typeof result === "string") return { ok: false, error: result };
  if (pos < t.length) return { ok: false, error: "Trailing tokens" };
  return { ok: true, value: result };
}

export function formatFormulaValue(
  result: EvalResult,
  cfg: { decimals?: number; prefix?: string; suffix?: string },
): string {
  if (!result.ok) return `⚠ ${result.error}`;
  const decimals = cfg.decimals ?? 2;
  const fixed = result.value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${cfg.prefix ?? ""}${fixed}${cfg.suffix ?? ""}`;
}
