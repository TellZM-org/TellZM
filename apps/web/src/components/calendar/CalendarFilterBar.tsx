"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, Filter as FilterIcon, X } from "lucide-react";
import { personName } from "../../lib/person-name";
import { useTeams } from "../../hooks/useTeams";
import { useProjects } from "../../hooks/useProjects";
import { useBuckets } from "../../hooks/useBuckets";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";

type Axis = "userIds" | "teamIds" | "projectIds" | "bucketIds";

type Props = {
  workspaceId: string;
  values: Partial<Record<Axis, string[]>>;
  onChange: (axis: Axis, ids: string[]) => void;
};

/**
 * Filter chips for the master calendar — five popover multi-selects:
 *   Users (assignees / creators)
 *   Teams
 *   Projects
 *   Buckets (per-user)
 *
 * Each popover keeps the current selection live; closing it doesn't clear.
 * Clearing requires an explicit "Clear" affordance per popover or removing
 * each chip individually.
 */
export function CalendarFilterBar({ workspaceId, values, onChange }: Props) {
  const [open, setOpen] = useState<Axis | null>(null);

  const { data: members } = useWorkspaceMembers(workspaceId);
  const { data: teams } = useTeams(workspaceId);
  const { data: projects } = useProjects(workspaceId);
  const { data: buckets } = useBuckets();

  const userOptions = (members ?? [])
    .filter((m) => m.isActive)
    .map((m) => ({ id: m.user.id, label: personName(m.user) }));
  const teamOptions = (teams ?? []).map((t) => ({ id: t.id, label: t.name }));
  const projectOptions = (projects ?? []).map((p) => ({ id: p.id, label: p.name }));
  const bucketOptions = (buckets ?? []).map((b) => ({ id: b.id, label: b.name }));

  const totalSelected =
    (values.userIds?.length ?? 0) +
    (values.teamIds?.length ?? 0) +
    (values.projectIds?.length ?? 0) +
    (values.bucketIds?.length ?? 0);

  return (
    <div className="flex items-center gap-1.5">
      <FilterChip
        label="Users"
        axis="userIds"
        options={userOptions}
        selected={values.userIds ?? []}
        open={open === "userIds"}
        onToggleOpen={() => setOpen(open === "userIds" ? null : "userIds")}
        onChange={(ids) => onChange("userIds", ids)}
      />
      <FilterChip
        label="Teams"
        axis="teamIds"
        options={teamOptions}
        selected={values.teamIds ?? []}
        open={open === "teamIds"}
        onToggleOpen={() => setOpen(open === "teamIds" ? null : "teamIds")}
        onChange={(ids) => onChange("teamIds", ids)}
      />
      <FilterChip
        label="Projects"
        axis="projectIds"
        options={projectOptions}
        selected={values.projectIds ?? []}
        open={open === "projectIds"}
        onToggleOpen={() => setOpen(open === "projectIds" ? null : "projectIds")}
        onChange={(ids) => onChange("projectIds", ids)}
      />
      <FilterChip
        label="Buckets"
        axis="bucketIds"
        options={bucketOptions}
        selected={values.bucketIds ?? []}
        open={open === "bucketIds"}
        onToggleOpen={() => setOpen(open === "bucketIds" ? null : "bucketIds")}
        onChange={(ids) => onChange("bucketIds", ids)}
      />

      {totalSelected > 0 && (
        <button
          type="button"
          onClick={() => {
            onChange("userIds", []);
            onChange("teamIds", []);
            onChange("projectIds", []);
            onChange("bucketIds", []);
          }}
          className="flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] px-1.5"
          title="Clear all axis filters"
        >
          <X size={11} />
          Clear all
        </button>
      )}
    </div>
  );
}

function FilterChip({
  label,
  axis,
  options,
  selected,
  open,
  onToggleOpen,
  onChange,
}: {
  label: string;
  axis: Axis;
  options: Array<{ id: string; label: string }>;
  selected: string[];
  open: boolean;
  onToggleOpen: () => void;
  onChange: (ids: string[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");

  // Click-away
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onToggleOpen();
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open, onToggleOpen]);

  const filtered = search
    ? options.filter((o) => o.label.toLowerCase().includes(search.toLowerCase()))
    : options;

  const selectedSet = new Set(selected);
  const toggle = (id: string) => {
    const next = selectedSet.has(id)
      ? selected.filter((x) => x !== id)
      : [...selected, id];
    onChange(next);
  };

  const buttonLabel = selected.length === 0
    ? label
    : selected.length === 1
    ? options.find((o) => o.id === selected[0])?.label ?? `${label} (1)`
    : `${label} (${selected.length})`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={onToggleOpen}
        className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded-full border transition-colors ${
          selected.length > 0
            ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text)]"
            : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface)]"
        }`}
      >
        {selected.length === 0 && <FilterIcon size={11} />}
        <span className="truncate max-w-[140px]">{buttonLabel}</span>
        <ChevronDown size={11} />
      </button>

      {open && (
        <div className="absolute z-30 mt-1 w-64 right-0 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-lg p-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${label.toLowerCase()}…`}
            className="w-full px-2 py-1 text-xs bg-[var(--color-bg)] border border-[var(--color-border)] rounded mb-1.5 outline-none focus:ring-1 focus:ring-[var(--color-accent)]"
          />
          <div className="max-h-64 overflow-y-auto">
            {filtered.length === 0 && (
              <div className="text-xs text-[var(--color-text-muted)] italic px-2 py-1">
                No matches.
              </div>
            )}
            {filtered.map((o) => (
              <label
                key={o.id}
                className="flex items-center gap-2 px-2 py-1 rounded text-sm cursor-pointer hover:bg-[var(--color-surface-2)]"
              >
                <input
                  type="checkbox"
                  checked={selectedSet.has(o.id)}
                  onChange={() => toggle(o.id)}
                  className="shrink-0"
                />
                <span className="truncate">{o.label}</span>
              </label>
            ))}
          </div>
          {selected.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="w-full mt-1.5 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] py-1 border-t border-[var(--color-border)]"
            >
              Clear {label.toLowerCase()}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
