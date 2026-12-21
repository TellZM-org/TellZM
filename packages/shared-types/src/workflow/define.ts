import type { DescribeNames } from "./triggers/common.js";
import type { ZodType, ZodTypeDef } from "zod";
import type { ConditionField, ConfigField, ConfigFieldKind } from "./fields.js";
import type { WorkflowEvent, WorkflowItemKind } from "./events.js";
import type { TriggerType } from "./triggers/keys.js";

// Trigger and action definitions (spec 080, R1).
//
// An author writes a typed spec: `defineTrigger<C>({ configSchema, matches(config: C, …) })`.
// The helper returns an erased definition that the registry can hold together
// with every other trigger. The erased one parses the stored config with the
// schema before it calls the typed function, so a config that does not parse
// never matches, and describes itself as the bare label.

export type FieldDescriptor = ConfigField;
export type ConditionFieldDescriptor = ConditionField;

export const TRIGGER_CATEGORIES = [
  "task",
  "schedule",
  "webhook",
  "form",
  "process",
  "space",
  "table",
  "calendar",
  "page",
  "project",
  "member",
] as const;

export type TriggerCategory = (typeof TRIGGER_CATEGORIES)[number];

/** What an author writes for one trigger. `C` is the parsed config. */
export type TriggerSpec<C> = {
  type: TriggerType;
  label: string;
  category: TriggerCategory;
  itemKind: WorkflowItemKind;
  configSchema: ZodType<C, ZodTypeDef, unknown>;
  configFields: FieldDescriptor[];
  conditionFields: (config: C) => ConditionFieldDescriptor[];
  placeholders: (config: C) => string[];
  matches: (config: C, event: WorkflowEvent) => boolean;
  describe: (config: C, names?: DescribeNames) => string;
  /** Where the trigger is published from, for the catalogue's documentation. */
  firesFrom: string[];
};

declare const parsedConfigBrand: unique symbol;

/**
 * A trigger config that `parseConfig` has accepted. The brand exists only in the
 * type: nothing outside this module can name it, so `matchesParsed` accepts
 * nothing that `parseConfig` did not produce (short of a cast, which the code
 * base does not make).
 */
export type ParsedTriggerConfig = {
  readonly [parsedConfigBrand]: true;
  /** The parsed config. Read it through the trigger's own functions. */
  readonly config: unknown;
};

/** The outcome of parsing a stored trigger config once. */
export type ParseOutcome = { ok: true; value: ParsedTriggerConfig } | { ok: false };

/** A trigger as the registry holds it. The config is parsed with `configSchema` before every use. */
export type TriggerDefinition = {
  type: TriggerType;
  label: string;
  category: TriggerCategory;
  itemKind: WorkflowItemKind;
  configSchema: ZodType<unknown, ZodTypeDef, unknown>;
  configFields: FieldDescriptor[];
  firesFrom: string[];
  conditionFields: (config: unknown) => ConditionFieldDescriptor[];
  placeholders: (config: unknown) => string[];
  /** Parses the raw config once (`configSchema`). Use the result with `matchesParsed`. */
  parseConfig: (config: unknown) => ParseOutcome;
  /**
   * Matches an event against a config that `parseConfig` has accepted. It does not
   * parse, and it takes only the branded value, so raw JSON cannot reach it.
   */
  matchesParsed: (parsed: ParsedTriggerConfig, event: WorkflowEvent) => boolean;
  /** `parseConfig` followed by `matchesParsed`: a config that does not parse never matches. */
  matches: (config: unknown, event: WorkflowEvent) => boolean;
  describe: (config: unknown, names?: DescribeNames) => string;
};

export function defineTrigger<C>(spec: TriggerSpec<C>): TriggerDefinition {
  const parse = (config: unknown): C | null => {
    const result = spec.configSchema.safeParse(config);
    return result.success ? result.data : null;
  };
  const parseConfig = (config: unknown): ParseOutcome => {
    const parsed = parse(config);
    if (parsed === null) return { ok: false };
    // The one place a ParsedTriggerConfig is made. The brand has no runtime value, so
    // the assertion from the wider `{ config: unknown }` admits the sealed value here only.
    const sealed: { config: unknown } = { config: parsed };
    return { ok: true, value: sealed as ParsedTriggerConfig };
  };
  // `parsed.config` is the `C` that `parseConfig` stored, so this single cast is sound.
  const matchesParsed = (parsed: ParsedTriggerConfig, event: WorkflowEvent): boolean =>
    spec.matches(parsed.config as C, event);
  return {
    type: spec.type,
    label: spec.label,
    category: spec.category,
    itemKind: spec.itemKind,
    configSchema: spec.configSchema,
    configFields: spec.configFields,
    firesFrom: spec.firesFrom,
    conditionFields: (config) => {
      const parsed = parse(config);
      return parsed === null ? [] : spec.conditionFields(parsed);
    },
    placeholders: (config) => {
      const parsed = parse(config);
      return parsed === null ? [] : spec.placeholders(parsed);
    },
    parseConfig,
    matchesParsed,
    matches: (config, event) => {
      const parsed = parseConfig(config);
      return parsed.ok && matchesParsed(parsed.value, event);
    },
    // `names` names the ids the sentence mentions (a project, a section, a person); without it they keep a neutral word.
    describe: (config, names) => {
      const parsed = parse(config);
      return parsed === null ? spec.label : spec.describe(parsed, names);
    },
  };
}

/** What an author writes for one action. The authority check lives in the API (R6), not here. */
export type ActionSpec<C> = {
  type: string;
  label: string;
  category: string;
  configSchema: ZodType<C, ZodTypeDef, unknown>;
  configFields: FieldDescriptor[];
  /** True when the step reaches outside the workspace (email, webhook, web address). */
  outsideEffect: boolean;
  describe: (config: C, names?: DescribeNames) => string;
};

export type ActionDefinition = {
  type: string;
  label: string;
  category: string;
  configSchema: ZodType<unknown, ZodTypeDef, unknown>;
  configFields: FieldDescriptor[];
  outsideEffect: boolean;
  describe: (config: unknown, names?: DescribeNames) => string;
};

export function defineAction<C>(spec: ActionSpec<C>): ActionDefinition {
  const parse = (config: unknown): C | null => {
    const result = spec.configSchema.safeParse(config);
    return result.success ? result.data : null;
  };
  return {
    type: spec.type,
    label: spec.label,
    category: spec.category,
    configSchema: spec.configSchema,
    configFields: spec.configFields,
    outsideEffect: spec.outsideEffect,
    // `names` names the ids the sentence mentions (a project, a section, a person); without it they keep a neutral word.
    describe: (config, names) => {
      const parsed = parse(config);
      return parsed === null ? spec.label : spec.describe(parsed, names);
    },
  };
}

/** Builds one config field descriptor. `dependsOn` names the field whose value scopes this one. */
export function configField(
  key: string,
  label: string,
  kind: ConfigFieldKind,
  required: boolean,
  dependsOn?: string,
): FieldDescriptor {
  return dependsOn === undefined ? { key, label, kind, required } : { key, label, kind, required, dependsOn };
}
