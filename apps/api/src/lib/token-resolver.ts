type TokenContext = {
  page: { id: string; title: string; properties: Record<string, unknown>; projectId: string | null; workspaceId: string };
  viewer: { id: string; email: string; name: string | null };
  today: string;
  now: string;
};

export function resolveTokens(filterTree: unknown, ctx: TokenContext): { resolved: unknown; warnings: string[] } {
  const warnings: string[] = [];
  const resolved = walkAndResolve(filterTree, ctx, warnings);
  return { resolved, warnings };
}

function walkAndResolve(node: unknown, ctx: TokenContext, warnings: string[]): unknown {
  if (node === null || node === undefined) return node;
  if (typeof node === "string") return resolveTokenString(node, ctx, warnings);
  if (Array.isArray(node)) return node.map(n => walkAndResolve(n, ctx, warnings));
  if (typeof node === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      result[key] = walkAndResolve(val, ctx, warnings);
    }
    return result;
  }
  return node;
}

function resolveTokenString(value: string, ctx: TokenContext, warnings: string[]): unknown {
  const tokenPattern = /\{\{(.+?)\}\}/g;
  let match;
  let hasToken = false;
  let resolved = value;

  while ((match = tokenPattern.exec(value)) !== null) {
    hasToken = true;
    const path = match[1]!.trim();
    const val = resolveTokenPath(path, ctx);
    if (val === undefined) {
      warnings.push(`Unknown token: {{${path}}}`);
      continue;
    }
    if (value === match[0]) return val; // full-value token, return typed
    resolved = resolved.replace(match[0], String(val));
  }
  return hasToken ? resolved : value;
}

function resolveTokenPath(path: string, ctx: TokenContext): unknown {
  // Handle date arithmetic: today - 30d, today + 7d
  const dateArith = path.match(/^today\s*([+-])\s*(\d+)d$/);
  if (dateArith) {
    const d = new Date(ctx.today);
    const offset = parseInt(dateArith[2]!) * (dateArith[1] === "+" ? 1 : -1);
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  }

  const WHITELIST: Record<string, (c: TokenContext) => unknown> = {
    "page.id": c => c.page.id,
    "page.title": c => c.page.title,
    "page.projectId": c => c.page.projectId,
    "page.workspaceId": c => c.page.workspaceId,
    "viewer.id": c => c.viewer.id,
    "viewer.email": c => c.viewer.email,
    "viewer.name": c => c.viewer.name,
    "today": c => c.today,
    "now": c => c.now,
  };

  const getter = WHITELIST[path];
  if (getter) return getter(ctx);

  // page.property.* — dynamic property access
  if (path.startsWith("page.property.")) {
    const propKey = path.slice("page.property.".length);
    return ctx.page.properties[propKey];
  }

  return undefined;
}

export function resolveHijriDate(date: Date): string {
  return new Intl.DateTimeFormat("ar-SA", {
    calendar: "islamic-umalqura",
    dateStyle: "long",
  }).format(date);
}

export function resolveTemplateVariables(
  blocks: any[],
  variableValues: Record<string, unknown>,
  locale?: string
): { resolved: any[]; warnings: string[] } {
  const warnings: string[] = [];
  const cloned = JSON.parse(JSON.stringify(blocks));
  const resolved = cloned.map((block: any) => walkBlock(block, variableValues, locale, warnings));
  return { resolved, warnings };
}

function walkBlock(
  block: any,
  vars: Record<string, unknown>,
  locale: string | undefined,
  warnings: string[]
): any {
  if (block === null || block === undefined) return block;
  if (typeof block === "string") return replaceVars(block, vars, locale, warnings);
  if (Array.isArray(block)) return block.map(b => walkBlock(b, vars, locale, warnings));
  if (typeof block !== "object") return block;

  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(block as Record<string, unknown>)) {
    result[key] = walkBlock(val, vars, locale, warnings);
  }
  return result;
}

function replaceVars(
  value: string,
  vars: Record<string, unknown>,
  locale: string | undefined,
  warnings: string[]
): unknown {
  const pattern = /\{\{(.+?)\}\}/g;
  let match;
  let hasPlaceholder = false;
  let resolved = value;

  while ((match = pattern.exec(value)) !== null) {
    hasPlaceholder = true;
    const key = match[1]!.trim();
    const varVal = vars[key];

    if (varVal === undefined || varVal === null || varVal === "") {
      warnings.push(`Unresolved variable: {{${key}}}`);
      resolved = resolved.replace(match[0], "");
      continue;
    }

    const formatted = formatVarValue(varVal, locale);
    if (value === match[0]) return typeof formatted === "string" ? formatted : formatted;
    resolved = resolved.replace(match[0], String(formatted));
  }

  if (hasPlaceholder) return resolved;
  return value;
}

function formatVarValue(val: unknown, locale: string | undefined): unknown {
  if (val === null || val === undefined) return "";

  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string" && !isNaN(Date.parse(val)) && /^\d{4}-\d{2}-\d{2}/.test(val)) return val;

  if (typeof val === "object" && val !== null && "id" in val && "name" in val) {
    return (val as { id: string; name: string }).name;
  }

  if (typeof val === "number") {
    if (locale) {
      try {
        return new Intl.NumberFormat(locale, { style: "currency", currency: guessCurrency(locale) }).format(val);
      } catch {
        return new Intl.NumberFormat(locale).format(val);
      }
    }
    return val;
  }

  return val;
}

function guessCurrency(locale: string): string {
  const map: Record<string, string> = {
    "en-US": "USD", "en-GB": "GBP", "ar-SA": "SAR", "ar-AE": "AED",
    "de-DE": "EUR", "fr-FR": "EUR", "ja-JP": "JPY", "zh-CN": "CNY",
  };
  return map[locale] ?? "USD";
}
