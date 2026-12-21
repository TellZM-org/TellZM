"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { BaseField, FieldValue, PublicFormField } from "@axon/shared-types";
import { RelationPicker } from "./RelationPicker";
import { MediaCell } from "./MediaCell";
import { HighlightedText } from "./SearchHighlightContext";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { richTextToHtml, toTiptapDoc } from "../../lib/rich-text";
import { StoredLink } from "../ui/StoredLink";
import { dateText } from "@axon/shared-types";
import { inputToMoment, momentToInput } from "./helpers/moment-input";

const TiptapEditor = dynamic(
  () => import("../blocks/TiptapEditor").then((m) => ({ default: m.TiptapEditor })),
  { ssr: false, loading: () => <div className="px-2 py-1 text-xs text-text-muted">Loading editor...</div> },
);

type Props = {
  field: BaseField | PublicFormField;
  value: FieldValue;
  readOnly?: boolean;
  recordId?: string;
  workspaceId?: string;
  publicFormToken?: string;
  onCommit: (value: FieldValue) => void;
};

export function CellEditor({ field, value, readOnly, recordId, workspaceId, publicFormToken, onCommit }: Props) {
  const [local, setLocal] = useState<FieldValue>(value);

  useEffect(() => {
    setLocal(value);
  }, [value]);

  // Media renders its own read-only mode (thumbnails stay clickable) rather
  // than collapsing to a text cell.
  if (field.type === "attachment") {
    return (
      <MediaCell
        value={value}
        config={field.config.type === "attachment" ? field.config : undefined}
        workspaceId={workspaceId}
        readOnly={readOnly ?? false}
        onCommit={onCommit}
      />
    );
  }

  if (readOnly || field.type === "formula")
    return <ReadCell field={field} value={value} workspaceId={workspaceId} />;

  switch (field.type) {
    case "text":
    case "long_text":
      return (
        <input
          type="text"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local || null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          className="w-full bg-transparent border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2"
        />
      );
    case "rich_text":
      return (
        <div>
          <TiptapEditor
            // Normalised, not cast. `local` is a Tiptap document when the
            // editor wrote it and a bare string when anything else did (the
            // MCP tools, imports). The old cast asserted the string was a
            // document; Tiptap then read it as HTML and collapsed every
            // newline, so a multi-paragraph description rendered as one block.
            content={toTiptapDoc(local)}
            compact
            workspaceId={workspaceId}
            onUpdate={(json) => {
              setLocal(json as FieldValue);
              onCommit(json as FieldValue);
            }}
            editable={!readOnly}
          />
        </div>
      );
    case "number":
      return (
        <input
          type="number"
          value={(local as number) ?? ""}
          onChange={(e) => setLocal(e.target.value === "" ? null : Number(e.target.value))}
          onBlur={() => onCommit(local)}
          className="w-full bg-transparent border-none outline-none text-sm text-text px-2 py-1 text-right tabular-nums focus:bg-surface-2"
        />
      );
    case "date":
    case "datetime": {
      const moment = field.type === "datetime";
      return (
        <input
          type={moment ? "datetime-local" : "date"}
          value={moment ? momentToInput(local) : typeof local === "string" ? local.slice(0, 10) : ""}
          onChange={(e) => setLocal(moment ? inputToMoment(e.target.value) : e.target.value || null)}
          onBlur={() => onCommit(local)}
          className="w-full bg-transparent border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2"
        />
      );
    }
    case "checkbox":
      return (
        <div className="px-2 py-1">
          <input
            type="checkbox"
            checked={local === true}
            onChange={(e) => onCommit(e.target.checked)}
            className="accent-accent"
          />
        </div>
      );
    case "select": {
      const cfg = field.config.type === "select" ? field.config : null;
      if (!cfg) return <span />;
      const current = typeof local === "string" ? local : null;
      const cachedLabels =
        ((field.config as unknown as { cachedLabels?: Record<string, string> }).cachedLabels) ?? {};
      const isOrphan = !!current && !cfg.options.some((o) => o.id === current);
      const orphanLabel = isOrphan
        ? cachedLabels[current as string] ?? `Unknown (${(current as string).slice(-6)})`
        : null;
      return (
        <select
          value={current ?? ""}
          onChange={(e) => onCommit(e.target.value || null)}
          className="w-full bg-surface border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2"
        >
          <option value="">—</option>
          {isOrphan && current && (
            <option value={current}>{orphanLabel} (former)</option>
          )}
          {cfg.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    case "multi_select": {
      const cfg = field.config.type === "multi_select" ? field.config : null;
      if (!cfg) return <span />;
      const selected = Array.isArray(local) ? (local as string[]) : [];
      const cachedLabels =
        ((field.config as unknown as { cachedLabels?: Record<string, string> }).cachedLabels) ?? {};
      const activeIds = new Set(cfg.options.map((o) => o.id));
      const orphanIds = selected.filter((id) => !activeIds.has(id));
      return (
        <div className="flex flex-wrap gap-1 px-2 py-1">
          {orphanIds.map((id) => {
            const label = cachedLabels[id] ?? `Unknown (${id.slice(-6)})`;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onCommit(selected.filter((s) => s !== id))}
                title={`${label} — no longer available, click to remove`}
                className="text-[10px] px-1.5 py-0.5 rounded border border-text-muted/40 text-text-muted bg-surface-2 italic"
              >
                {label}
              </button>
            );
          })}
          {cfg.options.map((o) => {
            const isOn = selected.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                onClick={() => {
                  const next = isOn ? selected.filter((s) => s !== o.id) : [...selected, o.id];
                  onCommit(next);
                }}
                className="text-[10px] px-1.5 py-0.5 rounded border"
                style={{
                  backgroundColor: isOn ? `${o.color}33` : "transparent",
                  borderColor: isOn ? o.color : "var(--color-border)",
                  color: isOn ? o.color : "var(--color-text-muted)",
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      );
    }
    case "user":
      return <UserCell value={local} workspaceId={workspaceId} onCommit={onCommit} />;
    case "relation":
      return (
        <RelationPicker
          field={field}
          value={value}
          recordId={recordId}
          workspaceId={workspaceId}
          publicFormToken={publicFormToken}
          onCommit={onCommit}
        />
      );
    case "url":
      return (
        <input
          type="url"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local || null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          placeholder="https://"
          className="w-full bg-transparent border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2"
        />
      );
    case "email":
      return (
        <input
          type="email"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local || null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          placeholder="name@example.com"
          className="w-full bg-transparent border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2"
        />
      );
    default:
      return <ReadCell field={field} value={value} workspaceId={workspaceId} />;
  }
}

function UserCell({
  value,
  workspaceId,
  onCommit,
}: {
  value: FieldValue;
  workspaceId: string | undefined;
  onCommit: (value: FieldValue) => void;
}) {
  const { data: members, isLoading } = useWorkspaceMembers(workspaceId);
  const current =
    value && typeof value === "object" && "userId" in (value as object)
      ? (value as { userId: string }).userId
      : null;
  const list = ((members ?? []) as Array<{
    userId: string;
    isActive: boolean;
    user: { id: string; name: string | null; email: string };
  }>).filter((m) => m.isActive);
  return (
    <select
      value={current ?? ""}
      onChange={(e) => {
        const id = e.target.value;
        onCommit(id ? ({ userId: id } as unknown as FieldValue) : null);
      }}
      disabled={!workspaceId || isLoading}
      className="w-full bg-surface border-none outline-none text-sm text-text px-2 py-1 focus:bg-surface-2 disabled:opacity-50"
    >
      <option value="">{isLoading ? "Loading…" : "Unassigned"}</option>
      {list.map((m) => (
        <option key={m.userId} value={m.userId}>
          {m.user.name ?? m.user.email}
        </option>
      ))}
    </select>
  );
}

function ReadCell({
  field,
  value,
  workspaceId,
}: {
  field: BaseField | PublicFormField;
  value: FieldValue;
  workspaceId?: string;
}) {
  // Called unconditionally (rules of hooks) and disabled without a workspace.
  // Only the `user` branch below reads it.
  const { data: members } = useWorkspaceMembers(workspaceId);
  if (field.type === "formula") {
    if (typeof value === "string" && value.startsWith("#ERR: ")) {
      return (
        <span className="px-2 py-1 text-xs text-danger" title={value.slice(6)}>
          #ERR
        </span>
      );
    }
    if (value === null || value === undefined || value === "") {
      return <span className="text-text-muted px-2 py-1 text-sm italic">—</span>;
    }
    if (typeof value === "boolean") {
      return (
        <span className="px-2 py-1 text-sm text-text">{value ? "✓" : "✗"}</span>
      );
    }
    if (typeof value === "number") {
      const cfg = field.config.type === "formula" ? field.config : null;
      const display = cfg?.returnType === "number" && !Number.isInteger(value)
        ? value.toFixed(2)
        : String(value);
      return (
        <span className="px-2 py-1 text-sm text-text tabular-nums">{display}</span>
      );
    }
    return <span className="px-2 py-1 text-sm text-text">{String(value)}</span>;
  }

  if (value === null || value === undefined)
    return <span className="text-text-muted px-2 py-1 text-sm italic">empty</span>;

  if (field.type === "select" && field.config.type === "select") {
    const opt = field.config.options.find((o) => o.id === value);
    return (
      <span
        className="text-xs px-1.5 py-0.5 rounded inline-block"
        style={{
          backgroundColor: opt ? `${opt.color}22` : "transparent",
          color: opt?.color,
        }}
      >
        {opt?.label ?? String(value)}
      </span>
    );
  }
  if (field.type === "multi_select" && Array.isArray(value)) {
    return (
      <div className="flex flex-wrap gap-1 px-2 py-1">
        {(value as string[]).map((id) => {
          const opt =
            field.config.type === "multi_select"
              ? field.config.options.find((o) => o.id === id)
              : null;
          return (
            <span
              key={id}
              className="text-[10px] px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: opt ? `${opt.color}22` : "transparent",
                color: opt?.color,
              }}
            >
              {opt?.label ?? id}
            </span>
          );
        })}
      </div>
    );
  }
  if (field.type === "checkbox") {
    return (
      <div className="px-2 py-1">
        <input type="checkbox" checked={value === true} readOnly className="accent-accent" />
      </div>
    );
  }
  if (field.type === "user") {
    if (value && typeof value === "object" && "userId" in (value as object)) {
      const uid = (value as { userId: string }).userId;
      // Was `uid.slice(-6)` — the last six characters of a cuid, which names
      // nobody. Resolve against the workspace members the editor already
      // loads; fall back to the id only when the person cannot be resolved
      // (no workspace in context, or a member who has since been removed), and
      // say so rather than presenting the fragment as if it were a name.
      const match = ((members ?? []) as Array<{
        userId: string;
        user: { name: string | null; email: string };
      }>).find((m) => m.userId === uid);
      const label = match ? match.user.name ?? match.user.email : null;
      return (
        <span className="text-sm text-text px-2 py-1" title={label ?? uid}>
          {label ?? `Unknown user (${uid.slice(-6)})`}
        </span>
      );
    }
    return <span className="text-text-muted px-2 py-1 text-sm italic">unassigned</span>;
  }
  if (field.type === "date" || field.type === "datetime") {
    return <span className="text-sm text-text px-2 py-1">{dateText(field.type, value)}</span>;
  }
  if (field.type === "url" && typeof value === "string") {
    return (
      <StoredLink
        href={value}
        className="text-sm text-accent hover:underline px-2 py-1 truncate block"
        textClassName="text-sm text-text px-2 py-1 truncate block"
      >
        {value}
      </StoredLink>
    );
  }
  if (field.type === "email" && typeof value === "string") {
    return (
      <a
        href={`mailto:${value}`}
        className="text-sm text-accent hover:underline px-2 py-1 truncate block"
      >
        {value}
      </a>
    );
  }
  if (field.type === "checklist" && Array.isArray(value)) {
    const items = value as unknown as Array<{ text: string; checked: boolean }>;
    const done = items.filter((i) => i.checked).length;
    const allDone = done === items.length && items.length > 0;
    return (
      <span
        className={`text-xs px-2 py-1 rounded ${
          allDone ? "text-success" : "text-text-muted"
        }`}
      >
        {done}/{items.length} done
      </span>
    );
  }
  if (field.type === "rich_text") {
    // Render the stored rich text with its formatting intact — bulleted and
    // numbered lists, bold/italic, links — instead of flattening it to plain
    // text (which dropped list markers entirely, so lists displayed as
    // unmarked prose). Handles both shapes a rich_text value takes: a Tiptap
    // document (from the editor) or a bare string (MCP tools, imports, or a
    // long_text field migrated to rich_text). The HTML is built here from a
    // fixed tag whitelist with escaped text, so it is safe to inject.
    const html = richTextToHtml(value);
    if (!html) {
      return <span className="text-text-muted px-2 py-1 text-sm italic">empty</span>;
    }
    return (
      <div
        className="px-2 py-1 text-sm text-text break-words [&_a]:text-accent [&_a]:underline"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <span className="text-sm text-text px-2 py-1 truncate">
      <HighlightedText text={String(value)} />
    </span>
  );
}
