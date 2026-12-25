import { createHash } from "node:crypto";
import type { WidgetConfig } from "@axon/shared-types";

// What of a figure is saved (spec 084, research R5 and R8). Names of people are taken out and only the user id
// stays, so that closing an account needs no change of saved figures. Pure functions, except for the lookup that
// `fillNames` gets as an argument.

/** A larger result is not a figure any more; it would make years of history slow to read and to keep. */
export const MAX_TILE_BYTES = 256 * 1024;

export const FORMER_MEMBER = "Former member";

const SINGLE_NUMBER_TILES = new Set(["NUMBER_TILE", "PROGRESS_BAR", "GOAL_TRACKER", "CALCULATED"]);
const PERSON_COLUMN = "assignee";

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasUserId(value: unknown): value is Json & { userId: string } {
  return isObject(value) && typeof value["userId"] === "string";
}

function without(value: Json, ...keys: string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/** A list of single records is a copy of customer data and would outlive the deletion of a record. */
export function listsRecords(config: Pick<WidgetConfig, "sourceKind" | "metric">): boolean {
  return config.sourceKind === "data_tables" && config.metric === "records_table";
}

/** The figures as they are saved, or null when they are not saved at all. */
export function stripFigures(config: Pick<WidgetConfig, "sourceKind" | "metric">, data: unknown): Json | null {
  if (listsRecords(config) || !isObject(data)) return null;
  const saved = without(data, "sparkline");

  if (Array.isArray(saved["series"])) {
    saved["series"] = saved["series"].map((line: unknown) => (hasUserId(line) ? without(line, "label") : line));
  }
  if (Array.isArray(saved["entries"])) {
    saved["entries"] = saved["entries"].map((entry: unknown) => (hasUserId(entry) ? without(entry, "name") : entry));
  }
  if (isObject(saved["people"]) && Array.isArray(saved["rows"])) {
    const people: Json = {};
    const tokens = new Map<string, string>();
    for (const [label, ids] of Object.entries(saved["people"])) {
      const token = `person:${tokens.size}`;
      tokens.set(label, token);
      people[token] = ids;
    }
    saved["people"] = people;
    saved["rows"] = saved["rows"].map((row: unknown) => {
      if (!isObject(row)) return row;
      const token = tokens.get(String(row[PERSON_COLUMN]));
      return token === undefined ? row : { ...row, [PERSON_COLUMN]: token };
    });
  }

  return Buffer.byteLength(JSON.stringify(saved)) > MAX_TILE_BYTES ? null : saved;
}

/** Every user id in saved figures. */
export function peopleIn(data: unknown): string[] {
  if (!isObject(data)) return [];
  const lines = [data["series"], data["entries"]].flatMap((list) => (Array.isArray(list) ? list : []));
  const ids = lines.filter(hasUserId).map((line) => line.userId);
  if (isObject(data["people"])) {
    for (const list of Object.values(data["people"])) {
      if (Array.isArray(list)) ids.push(...list.filter((id): id is string => typeof id === "string"));
    }
  }
  return ids;
}

/** Saved figures with the present names of the people in them. */
export function fillNames(data: unknown, names: ReadonlyMap<string, string>): unknown {
  if (!isObject(data)) return data;
  const nameOf = (id: string) => names.get(id) ?? FORMER_MEMBER;
  const shown = without(data, "people");
  if (Array.isArray(shown["series"])) {
    shown["series"] = shown["series"].map((line: unknown) => (hasUserId(line) ? { ...line, label: nameOf(line.userId) } : line));
  }
  if (Array.isArray(shown["entries"])) {
    shown["entries"] = shown["entries"].map((entry: unknown) => (hasUserId(entry) ? { ...entry, name: nameOf(entry.userId) } : entry));
  }
  const people = data["people"];
  if (isObject(people) && Array.isArray(shown["rows"])) {
    shown["rows"] = shown["rows"].map((row: unknown) => {
      const ids = isObject(row) ? people[String(row[PERSON_COLUMN])] : undefined;
      if (!isObject(row) || !Array.isArray(ids)) return row;
      return { ...row, [PERSON_COLUMN]: ids.map((id) => nameOf(String(id))).join(", ") };
    });
  }
  return shown;
}

/** The number of a single-number tile, for its history. */
export function numberOf(widgetType: string, data: unknown): number | null {
  if (!SINGLE_NUMBER_TILES.has(widgetType) || !isObject(data)) return null;
  const value = data["current"] ?? data["value"];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

function measured(config: unknown): unknown {
  return sorted(isObject(config) ? without(config, "showSparkline", "showComparison", "targetLine") : config);
}

/**
 * The same for the same kind and settings, whatever their order. Display-only settings do not count. `referred` are
 * the settings of the tiles that a formula refers to: its result changes its meaning with them.
 */
export function settingsKey(widgetType: string, config: unknown, referred: unknown[] = []): string {
  return createHash("sha256").update(JSON.stringify([widgetType, measured(config), ...referred.map(measured)])).digest("hex").slice(0, 32);
}
