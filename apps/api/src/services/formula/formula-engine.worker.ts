/**
 * Sandbox worker entry — imports ONLY nunjucks + this file (no fs/net/process.env).
 * Message contract: contracts/engine-sandbox.md
 */
import { parentPort } from "node:worker_threads";
import nunjucks from "nunjucks";

export type RenderRequest = {
  template: string;
  variables: Record<string, unknown>;
  limits: { outputBytes: number };
};

export type RenderResult =
  | { ok: true; output: string }
  | {
      ok: false;
      code: "TEMPLATE_ERROR" | "OUTPUT_TOO_LARGE" | "RUNTIME_ERROR";
      message: string;
      line?: number;
    };

/** Curated filter allowlist — common string/number/date/loop helpers only. */
const ALLOWED_FILTERS = new Set([
  "abs",
  "attr",
  "batch",
  "capitalize",
  "center",
  "default",
  "dictsort",
  "escape",
  "first",
  "float",
  "forceescape",
  "format",
  "groupby",
  "indent",
  "int",
  "join",
  "last",
  "length",
  "list",
  "lower",
  "nl2br",
  "random",
  "reject",
  "rejectattr",
  "replace",
  "reverse",
  "round",
  "select",
  "selectattr",
  "slice",
  "sort",
  "string",
  "striptags",
  "sum",
  "title",
  "trim",
  "truncate",
  "unique",
  "upper",
  "urlencode",
  "urlize",
  "wordcount",
  "wordwrap",
  "xmlattr",
]);

const BLOCKED_TEMPLATE_PATTERNS: RegExp[] = [
  /\brequire\s*\(/,
  /\bprocess\s*\./,
  /\bprocess\s*\[/,
  /\bglobal\s*\./,
  /\bglobalThis\b/,
  /\b__proto__\b/,
  /\bconstructor\s*\[/,
  /\bFunction\s*\(/,
  /\beval\s*\(/,
  /\bimport\s*\(/,
  /\bchild_process\b/,
  /\bfs\s*\./,
  /\bDeno\b/,
  /\bBuffer\s*\./,
];

const MAX_RANGE_SPAN = 10_000;

function sanitizeMessage(raw: string): string {
  return raw
    .replace(/\/[^\s'"]+/g, "[path]")
    .replace(/\bat\s+[^\s]+/g, "at [location]")
    .replace(/Error:\s*/g, "")
    .trim()
    .slice(0, 500);
}

function detectBlockedTemplate(template: string): string | null {
  for (const pattern of BLOCKED_TEMPLATE_PATTERNS) {
    if (pattern.test(template)) {
      return "Template uses a disallowed construct";
    }
  }
  return null;
}

function deepSafeData(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(deepSafeData);
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = deepSafeData(val);
  }
  return out;
}

function safeVariables(variables: Record<string, unknown>): Record<string, unknown> {
  const safe = deepSafeData(variables);
  if (typeof safe === "object" && safe !== null && !Array.isArray(safe)) {
    return safe as Record<string, unknown>;
  }
  return Object.create(null);
}

function cappedRange(...args: number[]): number[] {
  let start = 0;
  let stop = 0;
  let step = 1;
  if (args.length === 1) {
    stop = args[0]!;
  } else if (args.length === 2) {
    start = args[0]!;
    stop = args[1]!;
  } else {
    start = args[0]!;
    stop = args[1]!;
    step = args[2] ?? 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(stop) || !Number.isFinite(step) || step === 0) {
    return [];
  }
  const span = Math.abs(Math.floor((stop - start) / step));
  if (span > MAX_RANGE_SPAN) {
    throw new Error("Range span exceeds sandbox limit");
  }
  const out: number[] = [];
  if (step > 0) {
    for (let i = start; i < stop; i += step) out.push(i);
  } else {
    for (let i = start; i > stop; i += step) out.push(i);
  }
  return out;
}

function createSafeEnvironment(): nunjucks.Environment {
  const env = new nunjucks.Environment(null, {
    autoescape: true,
    throwOnUndefined: false,
  });

  const envFilters = (env as unknown as { filters: Record<string, unknown> }).filters;
  for (const name of Object.keys(envFilters)) {
    if (!ALLOWED_FILTERS.has(name)) {
      delete envFilters[name];
    }
  }

  env.addGlobal("range", cappedRange);
  env.addGlobal("cycler", (...items: unknown[]) => {
    let idx = 0;
    return () => items[idx++ % items.length];
  });
  env.addGlobal("joiner", (sep = ", ") => {
    let first = true;
    return () => {
      if (first) {
        first = false;
        return "";
      }
      return sep;
    };
  });

  return env;
}

/** Worker threads break `instanceof TemplateError`; fall back to shape check. */
function asTemplateError(err: unknown): { message: string; lineno?: number } | null {
  if (err instanceof nunjucks.lib.TemplateError) {
    return { message: err.message, lineno: err.lineno };
  }
  if (
    err &&
    typeof err === "object" &&
    "lineno" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    const te = err as { message: string; lineno?: number };
    return { message: te.message, lineno: te.lineno };
  }
  return null;
}

const TEMPLATE_SYNTAX_PATTERNS = [
  /unexpected token/i,
  /unknown block tag/i,
  /expected symbol/i,
  /parse error/i,
  /attempted to output null or undefined/i,
];

function parseLineFromMessage(message: string): number | undefined {
  const match = /\[Line (\d+),/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

function isLikelyTemplateSyntaxError(message: string): boolean {
  if (/template not found/i.test(message)) return false;
  return TEMPLATE_SYNTAX_PATTERNS.some((pattern) => pattern.test(message));
}

function renderRequest(request: RenderRequest): RenderResult {
  const blocked = detectBlockedTemplate(request.template);
  if (blocked) {
    return { ok: false, code: "RUNTIME_ERROR", message: blocked };
  }

  const env = createSafeEnvironment();
  const context = safeVariables(request.variables);

  let output: string;
  try {
    output = env.renderString(request.template, context);
  } catch (err: unknown) {
    const templateErr = asTemplateError(err);
    if (templateErr) {
      return {
        ok: false,
        code: "TEMPLATE_ERROR",
        message: sanitizeMessage(templateErr.message),
        line: templateErr.lineno,
      };
    }
    const message =
      err instanceof Error ? sanitizeMessage(err.message) : "Template render failed";
    if (isLikelyTemplateSyntaxError(message)) {
      return {
        ok: false,
        code: "TEMPLATE_ERROR",
        message,
        line: parseLineFromMessage(message),
      };
    }
    return { ok: false, code: "RUNTIME_ERROR", message };
  }

  const bytes = Buffer.byteLength(output, "utf8");
  if (bytes > request.limits.outputBytes) {
    return {
      ok: false,
      code: "OUTPUT_TOO_LARGE",
      message: "Rendered output exceeds the size limit",
    };
  }

  return { ok: true, output };
}

if (parentPort) {
  parentPort.on("message", (request: RenderRequest) => {
    try {
      parentPort!.postMessage(renderRequest(request));
    } catch (err: unknown) {
      const message = err instanceof Error ? sanitizeMessage(err.message) : "Render failed";
      parentPort!.postMessage({
        ok: false,
        code: "RUNTIME_ERROR",
        message,
      } satisfies RenderResult);
    }
  });
}
