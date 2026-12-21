"use client";

import { useCallback, useEffect, useState } from "react";
import type { FilterTree, FilterLeaf } from "@axon/shared-types";

/**
 * Filter state for a space's entry list / board.
 *
 * `fields` maps a select field's id → the option ids selected for it. This is
 * deliberately field-explicit: there is one filter per real select field
 * (Status, Priority, Severity, Impact, …), each targeting its own field id.
 * The old shape hardcoded `statusIds`/`priorityIds` and resolved them to a
 * physical field with positional/name heuristics, which silently bound the
 * "Status" filter to whichever field those heuristics picked (Severity in some
 * spaces). Keying by field id removes the ambiguity entirely.
 *
 * `typeIds` (content-type ids) stays separate because `__contentTypeId` lives
 * inside the record's values JSON, is not a BaseField, and so cannot be a
 * FilterTree leaf — it is filtered client-side, the way it already worked.
 */
export type EntryFilterState = {
  fields: Record<string, string[]>;
  typeIds: string[];
  /** date/datetime field id → inclusive range (either bound optional). */
  dates: Record<string, { from?: string; to?: string }>;
  /** field id → true when the selection is negated ("is not" instead of "is"). */
  negate: Record<string, boolean>;
};

export const EMPTY_FILTER_STATE: EntryFilterState = { fields: {}, typeIds: [], dates: {}, negate: {} };

/**
 * Content type is deliberately absent from the tree (see above). Every select
 * field with a non-empty selection becomes one `is_any_of` leaf; the leaves are
 * AND-ed, so selecting values across two fields narrows, while multiple values
 * within one field widen (OR).
 */
export function buildFilterTree(state: EntryFilterState): FilterTree {
  const children: FilterLeaf[] = [];
  for (const [fieldId, ids] of Object.entries(state.fields)) {
    if (fieldId && ids.length > 0) {
      const op = state.negate?.[fieldId] ? "is_none_of" : "is_any_of";
      children.push({ fieldId, op, value: ids });
    }
  }
  // Date ranges: one inclusive `in_range` leaf per field with any bound set.
  for (const [fieldId, range] of Object.entries(state.dates ?? {})) {
    if (fieldId && range && (range.from || range.to)) {
      children.push({ fieldId, op: "in_range", value: { from: range.from, to: range.to } });
    }
  }
  return { op: "and", children };
}

const TYPE_PARAM = "type";
const NEG_PARAM = "neg";
const FIELD_PREFIX = "f_";
const DATE_PREFIX = "d_";

/** True for a query param this hook owns (a field, date, negation, or type filter). */
function isOwnedParam(key: string): boolean {
  return (
    key === TYPE_PARAM ||
    key === NEG_PARAM ||
    key.startsWith(FIELD_PREFIX) ||
    key.startsWith(DATE_PREFIX)
  );
}

export function encodeFilterState(state: EntryFilterState): string {
  const p = new URLSearchParams();
  // Stable key order so the encoded string round-trips deterministically.
  for (const fieldId of Object.keys(state.fields).sort()) {
    const ids = state.fields[fieldId];
    if (ids && ids.length > 0) p.set(`${FIELD_PREFIX}${fieldId}`, ids.join(","));
  }
  // Date ranges encoded as `d_<fieldId>=<from>..<to>` (either side may be blank).
  for (const fieldId of Object.keys(state.dates ?? {}).sort()) {
    const r = state.dates[fieldId];
    if (r && (r.from || r.to)) p.set(`${DATE_PREFIX}${fieldId}`, `${r.from ?? ""}..${r.to ?? ""}`);
  }
  // Negated field ids (only those that actually have a selection).
  const negated = Object.keys(state.negate ?? {})
    .filter((fid) => state.negate[fid] && (state.fields[fid]?.length ?? 0) > 0)
    .sort();
  if (negated.length > 0) p.set(NEG_PARAM, negated.join(","));
  if (state.typeIds.length > 0) p.set(TYPE_PARAM, state.typeIds.join(","));
  return p.toString();
}

export function decodeFilterState(qs: string): EntryFilterState {
  const p = new URLSearchParams(qs);
  const fields: Record<string, string[]> = {};
  const dates: Record<string, { from?: string; to?: string }> = {};
  for (const [key, raw] of p.entries()) {
    if (key.startsWith(FIELD_PREFIX) && raw) {
      const ids = raw.split(",").filter(Boolean);
      if (ids.length > 0) fields[key.slice(FIELD_PREFIX.length)] = ids;
    } else if (key.startsWith(DATE_PREFIX) && raw) {
      const [from, to] = raw.split("..");
      if (from || to) dates[key.slice(DATE_PREFIX.length)] = { from: from || undefined, to: to || undefined };
    }
  }
  const negate: Record<string, boolean> = {};
  const negRaw = p.get(NEG_PARAM);
  if (negRaw) for (const fid of negRaw.split(",").filter(Boolean)) negate[fid] = true;
  const type = p.get(TYPE_PARAM);
  return { fields, dates, negate, typeIds: type ? type.split(",").filter(Boolean) : [] };
}

/**
 * Binds filter state to the query string with history.replaceState, matching
 * useEntryUrlParam — the Next router is deliberately not involved, so changing
 * a filter does not remount the page.
 */
export function useEntryFilters(): [EntryFilterState, (next: EntryFilterState) => void] {
  const [state, setState] = useState<EntryFilterState>(() =>
    typeof window === "undefined" ? EMPTY_FILTER_STATE : decodeFilterState(window.location.search),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => setState(decodeFilterState(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const update = useCallback((next: EntryFilterState) => {
    setState(next);
    if (typeof window === "undefined") return;
    // Preserve any params we do not own, notably ?entry=<id>.
    const current = new URLSearchParams(window.location.search);
    for (const key of Array.from(current.keys())) {
      if (isOwnedParam(key)) current.delete(key);
    }
    const mine = new URLSearchParams(encodeFilterState(next));
    for (const [k, v] of mine.entries()) current.set(k, v);
    const qs = current.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, []);

  return [state, update];
}
