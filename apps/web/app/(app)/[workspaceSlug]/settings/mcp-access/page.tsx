"use client";

import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useMcpPolicy, useUpdateMcpPolicy } from "../../../../../src/hooks/useMcpPolicy";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

export default function McpAccessSettingsPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string }>();
  const workspaceSlug = params?.workspaceSlug ?? "";
  const { data: workspace } = useWorkspaceBySlug(workspaceSlug);
  const workspaceId = workspace?.id;
  const policy = useMcpPolicy(workspaceId);
  const update = useUpdateMcpPolicy(workspaceId);

  if (policy.isPending) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (policy.isError || !policy.data) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger flex items-start gap-3">
          <Lock size={16} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-medium">You don&apos;t have permission to view this page.</div>
            <div className="text-text-muted text-xs mt-1">
              MCP access policy is managed by workspace administrators. If you need to enable MCP
              for yourself or a teammate, contact an admin.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const enabled = policy.data.enabled;

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-8">
      {/* Header */}
      <div>
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center">
            <ShieldCheck size={20} className="text-accent" />
          </div>
          <h1 className="text-xl font-semibold text-text">MCP Access</h1>
        </div>
        <p className="text-sm text-text-muted">
          Control whether members of this workspace can connect AI assistants (Claude, ChatGPT,
          or any MCP-compatible client). Two layers must both allow: the workspace-wide master
          switch below, <em>and</em> the per-role <code className="text-xs font-mono">use_mcp_tools</code> capability.
        </p>
      </div>

      {/* Master switch card */}
      <div className="border border-border rounded-xl p-5 bg-surface">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-text mb-1">
              Enable MCP for this workspace
            </h2>
            <p className="text-xs text-text-muted leading-relaxed">
              When off, every MCP tool call returns an error <strong>regardless of role</strong>.
              Existing assistant connections aren&apos;t revoked — the next tool call simply fails
              with a clear error message until you turn this back on.
            </p>
          </div>
          <button
            type="button"
            onClick={() => update.mutate(!enabled)}
            disabled={update.isPending}
            aria-pressed={enabled}
            aria-label="Enable MCP for this workspace"
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 disabled:opacity-50 ${
              enabled ? "bg-accent" : "bg-surface-2 border border-border"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                enabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Warning banner when master is off */}
      {!enabled && (
        <div className="rounded-xl border border-warning/40 bg-warning/10 p-4 flex items-start gap-3 text-sm text-text">
          <ShieldAlert size={16} className="mt-0.5 shrink-0 text-warning" />
          <div>
            <div className="font-medium">MCP is currently disabled workspace-wide.</div>
            <div className="text-text-muted text-xs mt-1">
              The per-role settings below have no effect until you re-enable the master switch.
            </div>
          </div>
        </div>
      )}

      {/* Per-role table */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-semibold text-text uppercase tracking-wider">
              Per-role access
            </h2>
            <p className="text-xs text-text-muted mt-1">
              The <code className="text-[11px] font-mono">use_mcp_tools</code> capability on each
              role. Edit a role to change this — open{" "}
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles`}
                className="text-accent hover:underline"
              >
                Roles
              </Link>
              .
            </p>
          </div>
        </div>
        <div className="border border-border rounded-xl overflow-hidden bg-surface">
          <table className="w-full text-sm">
            <thead className="text-left text-text-muted bg-surface-2/50">
              <tr>
                <th className="px-4 py-2 font-medium">Role</th>
                <th className="px-4 py-2 font-medium">Type</th>
                <th className="px-4 py-2 font-medium text-right">MCP access</th>
              </tr>
            </thead>
            <tbody>
              {policy.data.roles.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-4 py-2.5 font-medium text-text">{r.name}</td>
                  <td className="px-4 py-2.5 text-text-muted text-xs">
                    {r.isBuiltIn ? "Built-in" : "Custom"}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                        enabled && r.useMcpTools
                          ? "text-success"
                          : r.useMcpTools
                            ? "text-text-muted"
                            : "text-text-muted"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          enabled && r.useMcpTools ? "bg-success" : "bg-text-muted/40"
                        }`}
                      />
                      {r.useMcpTools ? "Enabled" : "Disabled"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-text-muted mt-3 leading-relaxed">
          New custom roles default to <strong>disabled</strong>. Members and Guests default to
          disabled out of the box. Owner, Admin, Supervisor, and Team Leader default to enabled.
        </p>
      </section>
    </div>
  );
}
