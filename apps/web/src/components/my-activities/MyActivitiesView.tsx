"use client";

/**
 * MyActivitiesView — extracted from /processes/my-activities/page.tsx so it
 * can be mounted as the "Activities" tab on /work as well as remain at its
 * legacy URL.
 *
 * "Part of" = user triggered the instance OR is an active assignee on at
 * least one of its currently-active nodes. Server-side filter via
 * `involvingUserId=me`.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Briefcase, FileEdit, Loader2, Search, Workflow, X } from "lucide-react";
import { api } from "../../lib/api-client";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type DraftListItem = {
  id: string;
  templateId: string;
  templateName: string;
  templateNameAr: string | null;
  templateStatus: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  populatedFieldCount: number;
  createdAt: string;
  createdBy: { id: string; name: string | null };
  updatedAt: string;
  lastEditedBy: { id: string; name: string | null };
};

type Instance = {
  id: string;
  templateId: string;
  templateName: string;
  status: string;
  activeNodeRefs: string[];
  activeStageLabels: string[];
  triggeredById: string;
  triggeredBy: string | null;
  triggeredAt: string;
  slaDeadline: string | null;
  slaBreachedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  masterName: string;
  activeAssignees: Array<{ userId: string; name: string | null }>;
};

type Template = { id: string; name: string };

type ListResponse = { items: Instance[]; nextCursor: string | null; total: number };

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  REJECTED: "Rejected",
  BLOCKED_REVIEW: "Blocked",
  BLOCKED_PARALLEL: "Blocked",
  SLA_BREACHED: "SLA breached",
};

const STATUS_COLOR: Record<string, string> = {
  ACTIVE: "bg-info/10 text-info",
  COMPLETED: "bg-success/10 text-success",
  CANCELLED: "bg-text-muted/10 text-text-muted",
  REJECTED: "bg-danger/10 text-danger",
  BLOCKED_REVIEW: "bg-warning/10 text-warning",
  BLOCKED_PARALLEL: "bg-warning/10 text-warning",
  SLA_BREACHED: "bg-danger/10 text-danger",
};

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 604800) return `${Math.floor(sec / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function MyActivitiesView({
  workspaceId,
  workspaceSlug,
  showHeader = true,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  /** When mounted as a tab inside another page, hide the standalone H1 header. */
  showHeader?: boolean;
}) {
  const companySlug = useCompanySlug();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>("");
  const [templateId, setTemplateId] = useState<string>("");
  const [role, setRole] = useState<"any" | "triggered" | "assigned">("any");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");

  const { data: templates } = useQuery({
    queryKey: ["form-process-templates", workspaceId],
    queryFn: () => api.get<Template[]>(`/workspaces/${workspaceId}/form-process-templates`),
    enabled: !!workspaceId,
  });

  // The server shows drafts to people who start processes.
  const { isSuccess: isRightsKnown, hasCapability } = useMyCapabilities(workspaceId);
  const { data: drafts } = useQuery({
    queryKey: ["drafts", workspaceId],
    queryFn: () => api.get<DraftListItem[]>(`/workspaces/${workspaceId}/drafts`),
    enabled: !!workspaceId && isRightsKnown && hasCapability("trigger_processes"),
  });

  const queryString = useMemo(() => {
    const qs = new URLSearchParams();
    qs.set("involvingUserId", "me");
    if (search.trim()) qs.set("search", search.trim());
    if (status) qs.set("status", status);
    if (templateId) qs.set("templateId", templateId);
    if (from) qs.set("triggeredAfter", new Date(from).toISOString());
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      qs.set("triggeredBefore", end.toISOString());
    }
    qs.set("limit", "100");
    return qs.toString();
  }, [search, status, templateId, from, to]);

  const { data, isLoading } = useQuery({
    queryKey: ["my-activities", workspaceId, queryString],
    queryFn: () =>
      api.get<ListResponse>(`/workspaces/${workspaceId}/form-process-instances?${queryString}`),
    enabled: !!workspaceId,
  });

  const itemsRaw = data?.items ?? [];
  const items = useMemo(() => {
    if (role === "any") return itemsRaw;
    return itemsRaw.filter((i) => {
      const isTriggered = !!i.triggeredById;
      const isAssigned = i.activeAssignees.length > 0;
      if (role === "triggered")
        return isTriggered && (i.activeAssignees.length === 0 || i.status !== "ACTIVE");
      if (role === "assigned") return isAssigned;
      return true;
    });
  }, [itemsRaw, role]);

  const counts = useMemo(() => {
    const c = { active: 0, completed: 0, blocked: 0, cancelled: 0, rejected: 0 };
    for (const i of itemsRaw) {
      if (i.status === "ACTIVE") c.active += 1;
      else if (i.status === "COMPLETED") c.completed += 1;
      else if (i.status === "CANCELLED") c.cancelled += 1;
      else if (i.status === "REJECTED") c.rejected += 1;
      else c.blocked += 1;
    }
    return c;
  }, [itemsRaw]);

  const onClear = () => {
    setSearch("");
    setStatus("");
    setTemplateId("");
    setRole("any");
    setFrom("");
    setTo("");
  };
  const hasFilters = !!(search || status || templateId || role !== "any" || from || to);

  return (
    <div className={showHeader ? "bg-bg min-h-screen" : ""}>
      {showHeader && (
        <div className="max-w-6xl mx-auto px-6 py-3 border-b border-border flex items-center gap-3">
          <h1 className="text-sm font-semibold text-text inline-flex items-center gap-2">
            <Briefcase size={14} className="text-accent" />
            My Activities
          </h1>
          <span className="text-[11px] text-text-muted flex-1">
            Every process you triggered or are currently assigned to.
          </span>
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/library`}
            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 border border-border rounded text-text-muted hover:text-text hover:border-accent/40"
            title="Manage form-based process templates"
          >
            <Workflow size={12} /> Process Library
          </Link>
        </div>
      )}

      <div className={`${showHeader ? "max-w-6xl mx-auto px-6 py-4" : ""} space-y-4`}>
        {/* Drafts in progress */}
        {(drafts ?? []).length > 0 && (
          <section className="border border-border rounded-lg bg-surface overflow-hidden">
            <header className="px-3 py-2 border-b border-border bg-surface-2 flex items-center gap-2">
              <FileEdit size={13} className="text-warning" />
              <h2 className="text-xs font-semibold text-text">Drafts in progress</h2>
              <span className="text-[11px] text-text-muted">
                {drafts!.length} unsaved trigger{drafts!.length === 1 ? "" : "s"}
              </span>
            </header>
            <table className="w-full text-sm">
              <thead className="text-[10px] uppercase tracking-wider text-text-muted">
                <tr>
                  <th className="px-3 py-1.5 text-left">Template</th>
                  <th className="px-3 py-1.5 text-left">Fields</th>
                  <th className="px-3 py-1.5 text-left">Last edited</th>
                  <th className="px-3 py-1.5 text-left">By</th>
                  <th className="px-3 py-1.5 text-right" />
                </tr>
              </thead>
              <tbody>
                {drafts!.map((d) => (
                  <tr key={d.id} className="border-t border-border hover:bg-surface-2/50">
                    <td className="px-3 py-2">
                      <div className="font-medium text-text">{d.templateName}</div>
                      {d.templateNameAr && (
                        <div className="text-[11px] text-text-muted" dir="rtl" lang="ar">
                          {d.templateNameAr}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-text-muted">{d.populatedFieldCount}</td>
                    <td className="px-3 py-2 text-text-muted" title={fmtDate(d.updatedAt)}>
                      {relTime(d.updatedAt)}
                    </td>
                    <td className="px-3 py-2 text-text-muted">{d.lastEditedBy.name ?? "—"}</td>
                    <td className="px-3 py-2 text-right">
                      <Link
                        href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/templates/${d.templateId}/trigger?draftId=${d.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover"
                      >
                        Resume
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {/* Counters */}
        <div className="grid grid-cols-5 gap-3">
          <CounterCard label="Active" value={counts.active} color="text-info" />
          <CounterCard label="Blocked" value={counts.blocked} color="text-warning" />
          <CounterCard label="Rejected" value={counts.rejected} color="text-danger" />
          <CounterCard label="Completed" value={counts.completed} color="text-success" />
          <CounterCard label="Cancelled" value={counts.cancelled} color="text-text-muted" />
        </div>

        {/* Filters */}
        <div className="border border-border rounded-lg bg-surface p-3 grid grid-cols-1 md:grid-cols-6 gap-2">
          <div className="md:col-span-2 relative">
            <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search master record, fields, assignees…"
              className="w-full pl-7 pr-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
            />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="px-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
          >
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="COMPLETED">Completed</option>
            <option value="CANCELLED">Cancelled</option>
            <option value="REJECTED">Rejected</option>
            <option value="SLA_BREACHED">SLA breached</option>
          </select>
          <select
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
            className="px-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
          >
            <option value="">All templates</option>
            {(templates ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
            className="px-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
            title="Filter by my role"
          >
            <option value="any">Any role</option>
            <option value="triggered">I triggered</option>
            <option value="assigned">Assigned to me</option>
          </select>
          <div className="md:col-span-3 flex items-center gap-2">
            <label className="text-[11px] text-text-muted whitespace-nowrap">Triggered between</label>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="flex-1 px-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
            />
            <span className="text-text-muted text-[11px]">→</span>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="flex-1 px-2 py-1.5 text-xs bg-bg border border-border rounded focus:outline-none focus:border-accent"
            />
          </div>
          {hasFilters && (
            <div className="md:col-span-3 flex items-center justify-end">
              <button
                type="button"
                onClick={onClear}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-text-muted hover:text-text"
              >
                <X size={11} /> Clear filters
              </button>
            </div>
          )}
        </div>

        {/* Table */}
        {isLoading ? (
          <div className="flex items-center gap-2 text-text-muted text-sm">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </div>
        ) : items.length === 0 ? (
          <div className="border border-border rounded-lg bg-surface p-8 text-center">
            <p className="text-sm text-text-muted">
              {hasFilters
                ? "No instances match your filters."
                : "You aren't part of any process instance yet."}
            </p>
          </div>
        ) : (
          <div className="border border-border rounded-lg bg-surface overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-[11px] uppercase tracking-wider text-text-muted">
                <tr>
                  <th className="px-3 py-2 text-left">Process</th>
                  <th className="px-3 py-2 text-left">Template</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">Active stage</th>
                  <th className="px-3 py-2 text-left">Assignees</th>
                  <th className="px-3 py-2 text-left">Triggered</th>
                  <th className="px-3 py-2 text-left">SLA</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} className="border-t border-border hover:bg-surface-2/50">
                    <td className="px-3 py-2">
                      <Link
                        href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${i.id}/process`}
                        className="font-medium text-text hover:text-accent"
                      >
                        {i.masterName}
                      </Link>
                      <div className="text-[10px] text-text-muted">
                        triggered by {i.triggeredBy ?? "—"}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-text-muted">{i.templateName}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block px-1.5 py-0.5 text-[10px] uppercase tracking-wider rounded ${
                          STATUS_COLOR[i.status] ?? "bg-text-muted/10 text-text-muted"
                        }`}
                      >
                        {STATUS_LABELS[i.status] ?? i.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {i.activeStageLabels.length > 0 ? i.activeStageLabels.join(", ") : "—"}
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {i.activeAssignees.length === 0
                        ? "—"
                        : i.activeAssignees.map((a) => a.name).join(", ")}
                    </td>
                    <td className="px-3 py-2 text-text-muted" title={fmtDate(i.triggeredAt)}>
                      {relTime(i.triggeredAt)}
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {i.slaBreachedAt ? (
                        <span className="text-danger">breached</span>
                      ) : i.slaDeadline ? (
                        <span title={fmtDate(i.slaDeadline)}>
                          {fmtDate(i.slaDeadline).split(",")[0]}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function CounterCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="border border-border rounded-lg bg-surface px-3 py-2">
      <div className={`text-lg font-semibold ${color}`}>{value}</div>
      <div className="text-[11px] text-text-muted uppercase tracking-wider">{label}</div>
    </div>
  );
}
