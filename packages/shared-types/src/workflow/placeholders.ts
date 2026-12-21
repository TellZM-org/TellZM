import {
  addCalendarDays,
  addCalendarMonths,
  calendarDayInZone,
  formatIsoDay,
  wallClockAt,
} from "./schedule.js";

// Placeholders in templates (spec 080, R7 and FR-025).
//
// A template is text with `{{path}}` placeholders. A path names a value:
// `task.title`, `webhook.body.items[0].name`, `webhook.body["first name"]`. The
// save check accepts a path that the trigger offers (an exact entry, or a
// `prefix.*` entry that covers everything under the prefix). A placeholder may
// also be a date expression: `{{today}}`, `{{today + 7d}}`, `{{today - 2w}}`,
// `{{today + 1m}}`. A date expression that does not parse is an error. It is
// never read as "now".

/** Paths that every trigger's templates may use, in addition to the trigger's own. */
export const COMMON_PLACEHOLDER_PATHS = [
  "workflow.name",
  "item.url",
  "actor.name",
  "assignee.name",
] as const;

export type DateExpression = {
  /** Calendar days, or calendar months when `unit` is "m". Weeks are stored as days. */
  amount: number;
  unit: "d" | "m";
};

export type TemplateSegment =
  | { kind: "text"; text: string }
  | { kind: "path"; raw: string; path: string }
  | { kind: "date"; raw: string; expression: DateExpression }
  | { kind: "invalid"; raw: string; reason: "syntax" | "date" };

export type TemplateValidation =
  | { ok: true }
  | { ok: false; unknown: string[]; badDates: string[] };

/**
 * How substituted values are escaped. Literal template text is always kept as written.
 * - "html": for email bodies.
 * - "json": for embedding in a JSON string literal (the value, without its quotes).
 * - "none": plain text.
 */
export type EscapeMode = "html" | "json" | "none";

export type RenderOptions = {
  /** Default "none". */
  escape?: EscapeMode;
  /** Same as `escape: "html"`; `escape` wins when both are set. */
  escapeHtml?: boolean;
  /** Reference time for date expressions and for rendering dates. Defaults to now. */
  now?: Date;
  /** Zone for "today" and for rendering dates. Defaults to UTC. */
  timeZone?: string;
};

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

const IDENT_STEP = /[A-Za-z_][A-Za-z0-9_-]*/y;
const INDEX_STEP = /\d+/y;
const DATE_PATTERN = /^today(?:\s*([+-])\s*(\d{1,4})\s*([dwm]))?$/;
const DATE_START_PATTERN = /^today(?=$|[\s+-])/;
const RAW_LIMIT = 80;
const MAX_PATH_LENGTH = 200;


const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

/** Escapes text for use inside a JSON string literal (quotes not included). */
export function escapeJsonString(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

// ─── Paths ───────────────────────────────────────────────────────────

export type PathSegment = string | number;

/**
 * Parses a path into its steps. Grammar: an identifier, then any number of
 * `.identifier`, `[digits]` (array index) or `["quoted key"]` / `['quoted key']`.
 * Returns null when the text is not a path. Never throws.
 */
export function parsePath(path: string): PathSegment[] | null {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) return null;
  const steps: PathSegment[] = [];
  let at = 0;

  const readIdentifier = (): string | null => {
    IDENT_STEP.lastIndex = at;
    const match = IDENT_STEP.exec(path);
    if (match === null) return null;
    at = IDENT_STEP.lastIndex;
    return match[0];
  };

  const first = readIdentifier();
  if (first === null) return null;
  steps.push(first);

  while (at < path.length) {
    const character = path[at];
    if (character === ".") {
      at++;
      const name = readIdentifier();
      if (name === null) return null;
      steps.push(name);
    } else if (character === "[") {
      at++;
      const quote = path[at];
      if (quote === '"' || quote === "'") {
        const end = path.indexOf(quote, at + 1);
        if (end === -1) return null;
        steps.push(path.slice(at + 1, end));
        at = end + 1;
      } else {
        INDEX_STEP.lastIndex = at;
        const digits = INDEX_STEP.exec(path);
        if (digits === null) return null;
        steps.push(Number(digits[0]));
        at = INDEX_STEP.lastIndex;
      }
      if (path[at] !== "]") return null;
      at++;
    } else {
      return null;
    }
  }
  return steps;
}

/** Two parsed paths name the same value when every step matches (`[0]` and `["0"]` alike). */
function sameSteps(left: readonly PathSegment[], right: readonly PathSegment[]): boolean {
  return left.length === right.length && left.every((step, index) => String(step) === String(right[index]));
}

/**
 * Whether a template path is offered: an exact entry, or a `prefix.*` entry that covers
 * it. Both sides are compared as parsed steps, so a quoted key (`["first name"]`) or an
 * index (`items[0]`) is one step, not a string to split or prefix-match.
 */
function isOfferedPath(path: string, offered: ReadonlySet<string>): boolean {
  if (offered.has(path)) return true;
  const steps = parsePath(path);
  if (steps === null) return false;
  for (const entry of offered) {
    if (entry.endsWith(".*")) {
      const prefix = parsePath(entry.slice(0, -2));
      if (prefix === null || steps.length <= prefix.length) continue;
      if (sameSteps(steps.slice(0, prefix.length), prefix)) return true;
    } else {
      const entrySteps = parsePath(entry);
      if (entrySteps !== null && sameSteps(steps, entrySteps)) return true;
    }
  }
  return false;
}

/**
 * The value at a path. A flat key (`values["task.title"]`) wins when present;
 * otherwise the path is walked through nested objects and arrays. Only own
 * properties are read, so `{{constructor}}` or `{{__proto__}}` never reach the prototype.
 */
function resolveValue(values: Readonly<Record<string, unknown>>, path: string): unknown {
  if (Object.hasOwn(values, path)) return values[path];
  const steps = parsePath(path);
  if (steps === null) return undefined;
  let current: unknown = values;
  for (const step of steps) {
    if (typeof current !== "object" || current === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(current, step);
    if (descriptor === undefined) return undefined;
    current = descriptor.value;
  }
  return current;
}

// ─── Parsing ─────────────────────────────────────────────────────────

/** Parses the body of a date placeholder ("today", "today + 7d"). Null when it does not parse. */
export function parseDateExpression(text: string): DateExpression | null {
  const match = DATE_PATTERN.exec(text.trim());
  if (!match) return null;
  const sign = match[1];
  const digits = match[2];
  const unit = match[3];
  if (sign === undefined || digits === undefined || unit === undefined) {
    return { amount: 0, unit: "d" };
  }
  const magnitude = Number(digits);
  const amount = sign === "-" ? -magnitude : magnitude;
  if (unit === "w") return { amount: amount * 7, unit: "d" };
  return { amount, unit: unit === "m" ? "m" : "d" };
}

function classify(raw: string, inner: string): TemplateSegment {
  if (inner === "") return { kind: "invalid", raw, reason: "syntax" };
  if (DATE_START_PATTERN.test(inner)) {
    const expression = parseDateExpression(inner);
    return expression
      ? { kind: "date", raw, expression }
      : { kind: "invalid", raw, reason: "date" };
  }
  if (parsePath(inner) !== null) return { kind: "path", raw, path: inner };
  return { kind: "invalid", raw, reason: "syntax" };
}

/**
 * Splits a template into text and placeholders. It never throws: a malformed
 * placeholder becomes an "invalid" segment, so the save check can name it.
 * An unclosed `{{` makes the rest of the text one invalid segment.
 */
export function parseTemplate(template: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let cursor = 0;
  while (cursor < template.length) {
    const open = template.indexOf("{{", cursor);
    if (open === -1) {
      segments.push({ kind: "text", text: template.slice(cursor) });
      break;
    }
    if (open > cursor) {
      segments.push({ kind: "text", text: template.slice(cursor, open) });
    }
    const close = template.indexOf("}}", open + 2);
    if (close === -1) {
      segments.push({ kind: "invalid", raw: template.slice(open, open + RAW_LIMIT), reason: "syntax" });
      break;
    }
    const raw = template.slice(open, close + 2);
    segments.push(classify(raw, template.slice(open + 2, close).trim()));
    cursor = close + 2;
  }
  return segments;
}

/**
 * The save-time check. `availablePaths` is the set the trigger offers, plus
 * COMMON_PLACEHOLDER_PATHS where they apply. An entry ending in `.*` offers every
 * path under its prefix. Unknown paths and malformed placeholders are listed in
 * `unknown`; bad date expressions in `badDates`.
 */
export function validateTemplate(template: string, availablePaths: Iterable<string>): TemplateValidation {
  const offered = new Set(availablePaths);
  const unknown = new Set<string>();
  const badDates = new Set<string>();
  for (const segment of parseTemplate(template)) {
    if (segment.kind === "path" && !isOfferedPath(segment.path, offered)) {
      unknown.add(segment.raw);
    } else if (segment.kind === "invalid") {
      if (segment.reason === "date") {
        badDates.add(segment.raw);
      } else {
        unknown.add(segment.raw);
      }
    }
  }
  if (unknown.size === 0 && badDates.size === 0) return { ok: true };
  return { ok: false, unknown: [...unknown], badDates: [...badDates] };
}

// ─── Rendering ───────────────────────────────────────────────────────

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** "YYYY-MM-DD HH:mm" for an instant, in the given zone. */
function formatDateTime(date: Date, timeZone: string): string {
  if (Number.isNaN(date.getTime())) return "";
  const wall = wallClockAt(date.getTime(), timeZone);
  return `${pad(wall.year, 4)}-${pad(wall.month, 2)}-${pad(wall.day, 2)} ${pad(wall.hour, 2)}:${pad(wall.minute, 2)}`;
}

/**
 * Renders one value as text. Only a `Date` is formatted into the zone. A string is
 * rendered exactly as it is, even when it looks like an ISO date-time: the context
 * builders pass real date fields as Date objects.
 */
function stringify(value: unknown, timeZone: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) return formatDateTime(value, timeZone);
  if (Array.isArray(value)) {
    return value.map((item: unknown) => stringify(item, timeZone)).join(", ");
  }
  return JSON.stringify(value) ?? "";
}

function formatDateExpression(expression: DateExpression, now: Date, timeZone: string): string {
  const today = calendarDayInZone(now, timeZone);
  const shifted =
    expression.unit === "m"
      ? addCalendarMonths(today, expression.amount)
      : addCalendarDays(today, expression.amount);
  return formatIsoDay(shifted.year, shifted.month, shifted.day);
}

function escapeFor(mode: EscapeMode, text: string): string {
  if (mode === "html") return escapeHtml(text);
  if (mode === "json") return escapeJsonString(text);
  return text;
}

/** Where the scan of a JSON template stands: inside a string literal, and whether the last character was a lone backslash in one. */
type JsonScan = { inString: boolean; escaped: boolean };

/**
 * Moves the scan over template text (never over a value, which is already encoded).
 * A `"` toggles the string state unless a backslash in the string escapes it.
 */
function scanJsonText(text: string, state: JsonScan): void {
  for (const character of text) {
    if (state.escaped) {
      state.escaped = false;
    } else if (state.inString && character === "\\") {
      state.escaped = true;
    } else if (character === '"') {
      state.inString = !state.inString;
    }
  }
}

/**
 * A value as a whole JSON value, for a placeholder outside any string literal of a JSON
 * template: null and undefined are `null`, a Date is its zone format as a JSON string,
 * and anything else is its JSON form.
 */
function jsonValueText(value: unknown, timeZone: string): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(formatDateTime(value, timeZone));
  if (typeof value === "bigint") return JSON.stringify(String(value));
  return JSON.stringify(value) ?? "null";
}

/**
 * The text a placeholder renders to. In "json" mode a placeholder inside a string
 * literal is escaped as string content; one outside any string is a whole JSON value,
 * so every result of a JSON template parses (delta 06c point 4).
 */
function placeholderText(value: unknown, mode: EscapeMode, inString: boolean, timeZone: string): string {
  if (mode === "json" && !inString) return jsonValueText(value, timeZone);
  return escapeFor(mode, stringify(value, timeZone));
}

/**
 * Renders a template. Values are looked up by path: a flat key first, then the
 * nested value. A path with no value renders as empty text. A malformed
 * placeholder or a bad date expression throws a TemplateError, so the step fails
 * with a reason.
 */
export function renderTemplate(
  template: string,
  values: Readonly<Record<string, unknown>>,
  options: RenderOptions = {},
): string {
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) {
    throw new TemplateError("renderTemplate: 'now' is not a valid date");
  }
  const timeZone = options.timeZone ?? "UTC";
  const mode: EscapeMode = options.escape ?? (options.escapeHtml === true ? "html" : "none");
  const scan: JsonScan = { inString: false, escaped: false };
  let output = "";
  for (const segment of parseTemplate(template)) {
    if (segment.kind === "text") {
      output += segment.text;
      scanJsonText(segment.text, scan);
    } else if (segment.kind === "path") {
      output += placeholderText(resolveValue(values, segment.path), mode, scan.inString, timeZone);
    } else if (segment.kind === "date") {
      output += placeholderText(formatDateExpression(segment.expression, now, timeZone), mode, scan.inString, timeZone);
    } else {
      throw new TemplateError(
        segment.reason === "date"
          ? `Unknown date expression: ${segment.raw}`
          : `Malformed placeholder: ${segment.raw}`,
      );
    }
  }
  return output;
}
