"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  Copy,
  Check,
  ExternalLink,
  ShieldAlert,
  Sparkles,
  MessagesSquare,
  Loader2,
  Trash2,
  Activity,
} from "lucide-react";
import { api } from "../../../../../src/lib/api-client";
import { absoluteApiUrl } from "../../../../../src/lib/api-url";
import { getRuntimeConfig } from "../../../../../src/lib/runtime-config";

type AssistantConnection = {
  id: string;
  label: string | null;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  accessTokenExpiresAt: string;
  // Feature 077 — MCP listing profile ("agent" = 4 dispatch tools,
  // "full" = whole catalogue). Normalized server-side; null ⇒ "full".
  toolProfile: "agent" | "full";
  client: { id: string; name: string; vendor: string };
  workspace: { id: string; name: string; slug: string };
  invocationCount: number;
};

type Invocation = {
  id: string;
  toolName: string;
  paramsSummary: unknown;
  resultStatus: string;
  errorCode: string | null;
  durationMs: number;
  createdAt: string;
};

const SCOPES = [
  { key: "tasks.read", label: "Read your tasks" },
  { key: "tasks.write", label: "Create, update, and delete tasks" },
  { key: "projects.read", label: "Read your projects and sections" },
  { key: "projects.write", label: "Create and update projects and sections" },
  { key: "routines.read", label: "Read your routines and their runs" },
  { key: "routines.write", label: "Create and update routines" },
  { key: "datapoints.read", label: "Read routine data points" },
  { key: "datapoints.write", label: "Submit routine data point values" },
  { key: "base.read", label: "Read custom data tables and records" },
  { key: "base.write", label: "Create and update custom tables, fields, and records" },
  { key: "reports.read", label: "Read reports and analytics" },
  { key: "reports.write", label: "Create and edit reports and widgets" },
  { key: "gtd.read", label: "Read your personal GTD items" },
  { key: "gtd.write", label: "Create, update, and complete GTD items" },
  { key: "space.read", label: "Read spaces and entries" },
  { key: "space.write", label: "Create entries and add comments in spaces" },
  { key: "pages.read", label: "Read pages, blocks, and comments" },
  { key: "pages.write", label: "Create and edit pages and blocks" },
  { key: "forms.read", label: "Read forms and submissions" },
  { key: "forms.write", label: "Create, edit, and manage forms" },
  { key: "calendar.read", label: "Read sub-calendars, events, access grants" },
  { key: "calendar.write", label: "Manage sub-calendars, events, access grants, entity links" },
  { key: "apps.read", label: "Read composable apps, components, wires, instances, templates" },
  { key: "apps.write", label: "Create and manage composable apps and install templates" },
  { key: "teams.read", label: "Read teams and team membership" },
  { key: "teams.write", label: "Create teams and manage team members" },
  { key: "diagrams.read", label: "Read whiteboards, shapes, connections, drawio XML, and exported images" },
  { key: "diagrams.write", label: "Create and edit whiteboards (Excalidraw + drawio), shapes, connections, layout; manage embeds and library permissions" },
];

const AVAILABLE_TOOLS = [
  { name: "whoami / get_connected_workspace", desc: "Identity and which workspaces this connection can access." },
  { name: "list_projects / get_project", desc: "Read every project you can access, with sections and counts." },
  { name: "list_tasks / get_task / search_tasks", desc: "Query tasks by project, status, assignee, priority, or workspace-wide." },
  { name: "list_routines / get_routine / list_routine_runs", desc: "Read routines and their run history." },
  { name: "get_routine_task_values", desc: "Read historical data points submitted for routine tasks." },
  { name: "create_project / update_project", desc: "Draft new projects and edit their metadata." },
  { name: "create_section / update_section / delete_section", desc: "Manage sections and milestone sub-sections." },
  { name: "create_task / update_task / move_task / delete_task", desc: "Full CRUD for tasks including reparenting and moves." },
  { name: "update_routine / update_routine_task", desc: "Rename, pause, or tune an existing routine." },
  { name: "submit_routine_task_value", desc: "Submit a value for the current open run of a routine task." },
];

export default function AssistantsSettingsPage() {
  const [copied, setCopied] = useState(false);
  // Feature 077 — let the user embed a ?profile= override in the copied URL so
  // a coding-agent client (e.g. Claude Code, which can't be auto-detected at
  // consent — it registers as "Claude", same as chat) lands on the slim 4-tool
  // profile without editing the connection afterward. "none" = today's plain URL.
  const [copyProfile, setCopyProfile] = useState<"none" | "agent" | "full">("none");
  const params = useParams<{ workspaceSlug: string }>();
  const workspaceSlug = params?.workspaceSlug ?? "";
  const mcpBase = getRuntimeConfig().mcpUrl ?? "";
  // A host of its own takes the workspace in the path; under the app's address there is only /mcp.
  const mcpUrl = workspaceSlug && !mcpBase.endsWith("/mcp") ? `${mcpBase}/${workspaceSlug}` : mcpBase;
  const mcpUrlToCopy = copyProfile === "none" ? mcpUrl : `${mcpUrl}?profile=${copyProfile}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrlToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-8">
      {/* Header */}
      <div>
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center">
            <Bot size={20} className="text-accent" />
          </div>
          <h1 className="text-xl font-semibold text-text">AI Assistants</h1>
        </div>
        <p className="text-sm text-text-muted">
          Connect Claude, ChatGPT, or any MCP-compatible assistant to act on your behalf
          in the workspaces you select. The assistant signs in with OAuth, with no API keys
          or shared secrets, and you can revoke access at any time.
        </p>
      </div>

      {/* Server URL card */}
      <div data-guide="assistant-address" className="border border-border rounded-xl p-5 bg-surface">
        <div className="flex items-start justify-between gap-4 mb-3">
          <div>
            <h2 className="text-sm font-semibold text-text mb-1">MCP server URL</h2>
            <p className="text-xs text-text-muted">
              Paste this into your assistant's "Add custom integration" dialog.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copy()}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <code className="block w-full px-3 py-2 bg-bg border border-border rounded-md text-sm font-mono text-accent select-all">
          {mcpUrlToCopy}
        </code>
        <div className="flex items-center gap-2 mt-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            Tool profile in URL
          </span>
          <div
            className="flex items-center rounded-md border border-border overflow-hidden"
            role="group"
            aria-label="Tool profile to embed in the copied URL"
          >
            {(["none", "agent", "full"] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={copyProfile === p}
                onClick={() => setCopyProfile(p)}
                className={`px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider transition-colors ${
                  copyProfile === p
                    ? "bg-accent text-white"
                    : "bg-surface-2 text-text-muted hover:text-text"
                }`}
              >
                {p === "none" ? "None" : p === "agent" ? "Agent" : "Full"}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-text-muted mt-2">
          The same URL for every workspace: when you connect, you choose which ones the assistant can reach.
          {copyProfile !== "none" && (
            <>
              {" "}Adding <code className="font-mono text-accent">?profile={copyProfile}</code>{" "}
              asks the assistant to list{" "}
              {copyProfile === "agent"
                ? "only the 4 dispatch tools (whoami, query, batch, describe_tools) — ~95% less context per call"
                : "the full tool catalogue"}
              . It only selects which tools are listed — scopes and what&apos;s reachable are
              unchanged — and a client that strips the query string falls back to this
              connection&apos;s saved profile.
            </>
          )}
        </p>
      </div>

      {/* Active connections */}
      <ConnectionsSection />

      {/* Claude web walkthrough */}
      <section>
        <div className="flex items-center gap-2 mb-3">
          <Sparkles size={16} className="text-accent" />
          <h2 className="text-sm font-semibold text-text uppercase tracking-wider">
            Claude web (claude.ai)
          </h2>
        </div>
        <ol className="space-y-3 text-sm text-text">
          <Step num={1}>
            Open{" "}
            <a
              href="https://claude.ai"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline inline-flex items-center gap-0.5"
            >
              claude.ai
              <ExternalLink size={11} />
            </a>{" "}
            and sign in.
          </Step>
          <Step num={2}>
            Click your avatar in the bottom-left corner, then go to{" "}
            <strong>Settings → Integrations → Add custom integration</strong>.
          </Step>
          <Step num={3}>
            Paste the MCP server URL above (<code className="text-xs font-mono">{mcpUrl}</code>)
            into the <strong>Server URL</strong> field and click Continue.
          </Step>
          <Step num={4}>
            Claude opens a new browser tab. If you&apos;re not signed in to TellZM, you&apos;ll
            be asked to sign in first. Then you&apos;ll see the <strong>Connect Claude to TellZM</strong>{" "}
            consent screen.
          </Step>
          <Step num={5}>
            Select one or more workspaces the assistant can reach. <strong>It can only act inside
            the workspaces you select</strong> (personal workspaces are hidden unless you toggle
            them on, and you can optionally auto-include workspaces you create later).
          </Step>
          <Step num={6}>
            Review the permission checkboxes — uncheck anything you don&apos;t want to grant.
            Click <strong>Approve</strong>.
          </Step>
          <Step num={7}>
            You&apos;re returned to Claude automatically. In the chat, type{" "}
            <em>&quot;What workspace am I connected to?&quot;</em> — Claude should reply with
            your workspace name.
          </Step>
        </ol>
      </section>

      {/* ChatGPT walkthrough */}
      <section>
        <div className="flex items-center gap-2 mb-3">
          <MessagesSquare size={16} className="text-accent" />
          <h2 className="text-sm font-semibold text-text uppercase tracking-wider">
            ChatGPT
          </h2>
        </div>
        <ol className="space-y-3 text-sm text-text">
          <Step num={1}>
            Open ChatGPT and go to <strong>Settings → Connectors → Add custom connector</strong>.
          </Step>
          <Step num={2}>
            Paste the same MCP server URL (<code className="text-xs font-mono">{mcpUrl}</code>).
          </Step>
          <Step num={3}>
            Follow the same OAuth + consent flow: select the workspaces, choose the scopes,
            and approve.
          </Step>
          <Step num={4}>
            Start a new ChatGPT conversation and verify the integration is listed as connected.
          </Step>
        </ol>
        <p className="text-xs text-text-muted mt-3">
          Note: ChatGPT&apos;s custom-connector feature may require a paid plan and/or be gated to
          some accounts. If the option isn&apos;t visible, use Claude instead.
        </p>
      </section>

      {/* Permissions explainer */}
      <section>
        <h2 className="text-sm font-semibold text-text uppercase tracking-wider mb-3">
          What the assistant can see
        </h2>
        <p className="text-sm text-text-muted mb-3">
          You&apos;ll be asked to grant a subset of these scopes on the consent screen. Every
          scope is individually toggleable — grant only what you need.
        </p>
        <div className="border border-border rounded-xl overflow-hidden">
          {SCOPES.map((s, i) => (
            <div
              key={s.key}
              className={`flex items-center justify-between px-4 py-2.5 text-sm ${
                i > 0 ? "border-t border-border" : ""
              }`}
            >
              <span className="text-text">{s.label}</span>
              <code className="text-xs font-mono text-text-muted">{s.key}</code>
            </div>
          ))}
        </div>
      </section>

      {/* Available tools — v1 honesty block */}
      <section>
        <h2 className="text-sm font-semibold text-text uppercase tracking-wider mb-3">
          What&apos;s working today
        </h2>
        <div className="border border-border rounded-xl overflow-hidden">
          {AVAILABLE_TOOLS.map((t, i) => (
            <div
              key={t.name}
              className={`px-4 py-2.5 text-sm ${i > 0 ? "border-t border-border" : ""}`}
            >
              <code className="text-xs font-mono text-accent">{t.name}</code>
              <div className="text-xs text-text-muted mt-0.5">{t.desc}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Safety */}
      <section>
        <h2 className="text-sm font-semibold text-text uppercase tracking-wider mb-3">
          Safety & control
        </h2>
        <ul className="text-sm text-text-muted space-y-2 list-disc pl-5">
          <li>
            The assistant can only do what <strong>you</strong> can do in the selected workspaces.
            Team permissions, guest restrictions, and project membership all still apply.
          </li>
          <li>
            Every action the assistant performs is recorded with your identity <em>and</em> the
            assistant&apos;s name in the audit log.
          </li>
          <li>
            Tokens expire regularly and are hashed at rest — TellZM never stores the plaintext of
            your assistant&apos;s access token.
          </li>
          <li>
            Revoking access takes effect instantly. Use the <strong>Active connections</strong>{" "}
            section above, or revoke directly from the assistant&apos;s own integration settings.
          </li>
        </ul>
      </section>
    </div>
  );
}

function Step({ num, children }: { num: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <div className="w-6 h-6 rounded-full bg-surface-2 border border-border flex items-center justify-center text-xs font-semibold text-text-muted shrink-0">
        {num}
      </div>
      <div className="flex-1 pt-0.5 leading-relaxed">{children}</div>
    </li>
  );
}

function formatRelative(iso: string | null): string {
  if (!iso) return "never";
  const diffMs = Date.now() - new Date(iso).getTime();
  const s = Math.round(diffMs / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

function vendorIcon(vendor: string): string {
  return vendor.toLowerCase() === "claude" ? "🤖" : vendor.toLowerCase() === "chatgpt" ? "💬" : "🔌";
}

function ConnectionsSection() {
  const qc = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { data: connections = [], isLoading } = useQuery<AssistantConnection[]>({
    queryKey: ["assistant-connections"],
    queryFn: () => api.get<AssistantConnection[]>("/users/me/assistant-connections"),
    refetchInterval: 30_000,
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/assistant-connections/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assistant-connections"] });
    },
  });

  // Feature 077 — switch a connection's listing profile (Agent ⇄ Full).
  // Optimistic update with rollback; takes effect on the client's next
  // reconnect (FR-013).
  const setProfile = useMutation({
    mutationFn: (vars: { id: string; toolProfile: "agent" | "full" }) =>
      api.patch(`/assistant-connections/${vars.id}`, {
        toolProfile: vars.toolProfile,
      }),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["assistant-connections"] });
      const prev = qc.getQueryData<AssistantConnection[]>([
        "assistant-connections",
      ]);
      qc.setQueryData<AssistantConnection[]>(["assistant-connections"], (old) =>
        old
          ? old.map((c) =>
              c.id === vars.id ? { ...c, toolProfile: vars.toolProfile } : c,
            )
          : old,
      );
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(["assistant-connections"], ctx.prev);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["assistant-connections"] });
    },
  });

  const active = connections.filter((c) => !c.revokedAt);
  const revoked = connections.filter((c) => c.revokedAt);

  return (
    <section data-guide="assistant-connections">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-text uppercase tracking-wider">
          Active connections
        </h2>
        <span className="text-xs text-text-muted">
          {isLoading ? "Loading…" : `${active.length} active`}
        </span>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 size={20} className="animate-spin text-text-muted" />
        </div>
      ) : active.length === 0 ? (
        <div className="border border-border rounded-xl p-6 text-center">
          <Bot size={24} className="mx-auto text-text-muted mb-2" />
          <p className="text-sm text-text">No active AI assistant connections.</p>
          <p className="text-xs text-text-muted mt-1">
            Follow the walkthrough below to add one.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {active.map((c) => (
            <div
              key={c.id}
              className="border border-border rounded-xl bg-surface overflow-hidden"
            >
              <div className="flex items-start gap-3 p-4">
                <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center text-xl shrink-0">
                  {vendorIcon(c.client.vendor)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="text-sm font-medium text-text truncate">
                      {c.client.name}
                    </h3>
                    <span className="text-[10px] uppercase tracking-wider text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">
                      {c.workspace.name}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-text-muted">
                    <span>Connected {formatRelative(c.createdAt)}</span>
                    <span>·</span>
                    <span>Last used {formatRelative(c.lastUsedAt)}</span>
                    <span>·</span>
                    <span>{c.invocationCount} tool calls</span>
                  </div>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {c.scopes.map((s) => (
                      <span
                        key={s}
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          s.endsWith(".write")
                            ? "border-warning/40 bg-warning/10 text-warning"
                            : "border-border bg-surface-2 text-text-muted"
                        }`}
                      >
                        {s}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  {/* Feature 077 — listing profile switch (Agent = 4 dispatch
                      tools, Full = whole catalogue). Same reach, same
                      permissions either way; applies on reconnect. */}
                  <div
                    className="flex flex-col items-end gap-0.5"
                    title="Tool profile — which tools are listed to this assistant. Agent lists 4 dispatch tools (~95% less context per call); Full lists everything. Applies when the assistant reconnects."
                  >
                    <span className="text-[9px] font-semibold uppercase tracking-wider text-text-muted">
                      Tool profile
                    </span>
                    <div
                      className="flex items-center rounded-md border border-border overflow-hidden"
                      role="group"
                      aria-label={`Tool profile for ${c.client.name}`}
                    >
                      {(["agent", "full"] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          aria-pressed={c.toolProfile === p}
                          disabled={setProfile.isPending}
                          onClick={() => {
                            if (c.toolProfile !== p) {
                              setProfile.mutate({ id: c.id, toolProfile: p });
                            }
                          }}
                          className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider transition-colors disabled:opacity-50 ${
                            c.toolProfile === p
                              ? "bg-accent text-white"
                              : "bg-surface-2 text-text-muted hover:text-text"
                          }`}
                        >
                          {p === "agent" ? "Agent" : "Full"}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expandedId === c.id ? null : c.id)}
                    className="flex items-center gap-1 text-xs text-text-muted hover:text-text px-2 py-1 rounded hover:bg-surface-2 transition-colors"
                  >
                    <Activity size={12} />
                    {expandedId === c.id ? "Hide" : "Activity"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Revoke access for ${c.client.name}? The next tool call from this assistant will fail.`)) {
                        revoke.mutate(c.id);
                      }
                    }}
                    disabled={revoke.isPending}
                    className="flex items-center gap-1 text-xs text-danger hover:text-danger-hover px-2 py-1 rounded hover:bg-danger/10 transition-colors disabled:opacity-50"
                  >
                    <Trash2 size={12} />
                    Revoke
                  </button>
                </div>
              </div>
              {expandedId === c.id && <RecentInvocations connectionId={c.id} />}
            </div>
          ))}
        </div>
      )}

      {revoked.length > 0 && (
        <details className="mt-3">
          <summary className="text-xs text-text-muted hover:text-text cursor-pointer">
            {revoked.length} revoked connection{revoked.length === 1 ? "" : "s"}
          </summary>
          <div className="mt-2 space-y-1 text-xs text-text-muted">
            {revoked.slice(0, 10).map((c) => (
              <div key={c.id} className="px-3 py-1.5 border border-border rounded bg-surface-2/50">
                {vendorIcon(c.client.vendor)} {c.client.name} · {c.workspace.name} · revoked{" "}
                {formatRelative(c.revokedAt)}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function RecentInvocations({ connectionId }: { connectionId: string }) {
  const { data: invocations = [], isLoading } = useQuery<Invocation[]>({
    queryKey: ["assistant-invocations", connectionId],
    queryFn: () => api.get<Invocation[]>(`/assistant-connections/${connectionId}/invocations?limit=20`),
  });

  if (isLoading) {
    return (
      <div className="border-t border-border p-4 text-center">
        <Loader2 size={16} className="inline animate-spin text-text-muted" />
      </div>
    );
  }

  if (invocations.length === 0) {
    return (
      <div className="border-t border-border p-4 text-center text-xs text-text-muted">
        No tool calls yet from this connection.
      </div>
    );
  }

  return (
    <div className="border-t border-border bg-surface-2/30">
      <div className="px-4 py-2 text-[10px] uppercase tracking-wider text-text-muted font-semibold">
        Recent activity
      </div>
      <div className="max-h-64 overflow-y-auto">
        {invocations.map((inv) => (
          <div
            key={inv.id}
            className="flex items-center gap-3 px-4 py-2 text-xs border-t border-border/50"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                inv.resultStatus === "ok"
                  ? "bg-success"
                  : inv.resultStatus === "rate_limited"
                    ? "bg-warning"
                    : "bg-danger"
              }`}
            />
            <code className="font-mono text-text">{inv.toolName}</code>
            <span className="text-text-muted">{inv.durationMs}ms</span>
            {inv.errorCode && (
              <span className="text-danger text-[10px]">{inv.errorCode}</span>
            )}
            <span className="ml-auto text-text-muted">{formatRelative(inv.createdAt)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
