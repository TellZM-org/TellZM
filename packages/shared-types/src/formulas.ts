// Jinja Playground & System-Wide Formulas — shared types (feature 074)

import { z } from "zod";

export type FormulaAccessMode = "authenticated" | "public";
export type FormulaStatus = "draft" | "published" | "archived";

// ─── Input Variable declaration (embedded JSON) ─────────────────────────────

export const InputVariableTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "date",
  "object",
  "array",
]);

export type InputVariableType = z.output<typeof InputVariableTypeSchema>;

export const InputVariableDeclSchema = z.object({
  key: z.string().min(1),
  type: InputVariableTypeSchema,
  required: z.boolean().optional().default(false),
  label: z.string().optional(),
  labelAr: z.string().optional(),
  example: z.unknown().optional(),
});

export type InputVariableDecl = z.output<typeof InputVariableDeclSchema>;

// ─── Data dependency (allowlisted lookup) ───────────────────────────────────

export const FormulaDataDependencySchema = z.object({
  /** Variable name merged into the template context. */
  alias: z.string().min(1),
  tableId: z.string().min(1),
  /** Optional field-id projection; omit to return full record values. */
  fieldIds: z.array(z.string()).optional(),
  /** Optional row filter (same shape as base-table filters). */
  filter: z.unknown().optional(),
  /** Per-lookup row cap (bounded by engine config). */
  limit: z.number().int().positive().optional(),
});

export type FormulaDataDependency = z.output<typeof FormulaDataDependencySchema>;

// ─── DTOs ───────────────────────────────────────────────────────────────────

export type FormulaDTO = {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  description?: string | null;
  /** Current Jinja source (management UI only — not returned on public run). */
  template: string;
  /** Ready-to-use absolute URL for the published run route; null until published. */
  endpointUrl: string | null;
  accessMode: FormulaAccessMode;
  status: FormulaStatus;
  readsPlatformData: boolean;
  declaredInputs: InputVariableDecl[];
  dataDependencies?: FormulaDataDependency[] | null;
  currentVersion: number;
  publicAcknowledged: boolean;
  cacheTtlSeconds: number;
  cachePurgedAt?: string | null;
  requestCount: number;
  lastAccessedAt?: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
};

export type FormulaSummary = {
  id: string;
  name: string;
  slug: string;
  status: FormulaStatus;
  accessMode: FormulaAccessMode;
  readsPlatformData: boolean;
  currentVersion: number;
  publicAcknowledged: boolean;
  requestCount: number;
  lastAccessedAt?: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
};

/** A single `FormulaExecutionLog` row (data-model.md). */
export type FormulaExecutionLogEntry = {
  id: string;
  formulaId: string;
  version: number;
  source: "playground" | "page" | "wiki" | "api";
  outcome: "ok" | "error" | "blocked";
  cache?: "hit" | "miss" | "n/a" | null;
  durationMs?: number | null;
  callerId?: string | null;
  errorCode?: string | null;
  ip?: string | null;
  at: string;
};

// ─── Variable validation errors ─────────────────────────────────────────────

export type VariableValidationError =
  | { code: "MISSING_REQUIRED"; key: string; message: string }
  | { code: "WRONG_TYPE"; key: string; message: string; expected: InputVariableType };

// ─── Zod schemas (write / run surface) ──────────────────────────────────────

/** Read-cache TTL: 0 disables caching; else ≥ 300s (5 min floor). */
export const FormulaCacheTtlSecondsSchema = z
  .number()
  .int()
  .refine((v) => v === 0 || v >= 300, {
    message: "cacheTtlSeconds must be 0 (off) or at least 300 (5 min)",
  });

export const CreateFormulaSchema = z.object({
  name: z.string().min(1).max(200),
  slug: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be lowercase alphanumeric with hyphens")
    .optional(),
  description: z.string().max(2000).optional(),
  template: z.string().min(1),
  declaredInputs: z.array(InputVariableDeclSchema).optional(),
  cacheTtlSeconds: FormulaCacheTtlSecondsSchema.optional(),
});

export type CreateFormulaInput = z.output<typeof CreateFormulaSchema>;

export const UpdateFormulaSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  template: z.string().min(1).optional(),
  declaredInputs: z.array(InputVariableDeclSchema).optional(),
  accessMode: z.enum(["authenticated", "public"]).optional(),
  status: z.enum(["draft", "published", "archived"]).optional(),
  cacheTtlSeconds: FormulaCacheTtlSecondsSchema.optional(),
});

export type UpdateFormulaInput = z.output<typeof UpdateFormulaSchema>;

export const RunFormulaSchema = z.object({
  variables: z.record(z.string(), z.unknown()),
});

export type RunFormulaInput = z.output<typeof RunFormulaSchema>;

/** Playground preview — unsaved template + optional sample variables / data reads. */
export const PreviewFormulaSchema = z.object({
  template: z.string().min(1),
  variables: z.record(z.string(), z.unknown()).optional(),
  dataDependencies: z.array(FormulaDataDependencySchema).optional(),
  /** When previewing a saved formula, ties execution logs to that formula (FR-021). */
  formulaId: z.string().min(1).optional(),
});

export type PreviewFormulaInput = z.output<typeof PreviewFormulaSchema>;

/** POST /formulas/preview response payload (inside `{ success, data }`). */
export type PreviewFormulaResult =
  | { output: string }
  | { error: { code: string; message: string; line?: number } };

/** POST /formulas/:id/run response payload — same shape as preview. */
export type RunFormulaResult = PreviewFormulaResult;

/** Immutable version row returned by GET /formulas/:id/versions. */
export type FormulaVersionSummary = {
  id: string;
  formulaId: string;
  version: number;
  readsPlatformData: boolean;
  createdBy: { id: string; name: string };
  createdAt: string;
};

/**
 * A single active `FormulaApiKey` as surfaced to the manager UI
 * (`GET /formulas/:id/keys`). Metadata only — never a secret or its hash.
 */
export type FormulaApiKeySummary = {
  id: string;
  name: string | null;
  keyPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};

/**
 * Body for `POST /formulas/:id/keys`. `name` is an optional human label,
 * trimmed and length-capped; never a secret.
 */
export const IssueFormulaKeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional(),
});

export type IssueFormulaKeyInput = z.output<typeof IssueFormulaKeySchema>;

/**
 * Validate runtime `variables` against declared inputs (FR-016).
 * Extra keys are ignored; undefined non-required keys are allowed.
 */
export function validateVariablesAgainstDeclared(
  decls: InputVariableDecl[],
  variables: Record<string, unknown>,
): VariableValidationError[] {
  const errors: VariableValidationError[] = [];

  for (const decl of decls) {
    const value = variables[decl.key];
    const isMissing =
      value === undefined ||
      value === null ||
      (decl.type === "string" && value === "");

    if (decl.required !== false && isMissing) {
      errors.push({
        code: "MISSING_REQUIRED",
        key: decl.key,
        message: `Required variable "${decl.key}" is missing`,
      });
      continue;
    }

    if (value === undefined || value === null) continue;

    if (!matchesDeclaredType(decl.type, value)) {
      errors.push({
        code: "WRONG_TYPE",
        key: decl.key,
        message: `Variable "${decl.key}" must be of type ${decl.type}`,
        expected: decl.type,
      });
    }
  }

  return errors;
}

function matchesDeclaredType(type: InputVariableType, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return typeof value === "string" && !Number.isNaN(Date.parse(value));
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    default:
      return false;
  }
}
