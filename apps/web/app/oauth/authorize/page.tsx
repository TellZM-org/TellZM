"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@edition/auth";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ShieldAlert, Check, Workflow, X } from "lucide-react";
import { api } from "../../../src/lib/api-client";
import { assignLocation } from "../../../src/lib/navigate";
import { allowedOAuthRedirect } from "../../../src/lib/oauth-redirect";
import { useWorkspaces } from "../../../src/hooks/useWorkspace";
import { useMyCompanies } from "../../../src/hooks/useCompanies";

type Workspace = { id: string; name: string; slug: string; companyId: string; isPersonal?: boolean };

// Feature 077 — public, non-sensitive OAuth client metadata so the consent
// screen can show the registered client name and pre-select the detected
// MCP tool profile ("agent" for known coding-agent clients, else "full").
type OAuthClientInfo = {
  clientName: string;
  vendor: string;
  detectedToolProfile: "agent" | "full";
};

type ToolProfile = "agent" | "full";

type ScopeGroup = {
  title: string;
  scopes: Array<{ key: string; label: string; isWrite: boolean }>;
};

const SCOPE_GROUPS: ScopeGroup[] = [
  {
    title: "Projects & sections",
    scopes: [
      {
        key: "projects.read",
        label: "Read your projects, sections, milestones, and process templates",
        isWrite: false,
      },
      {
        key: "projects.write",
        label:
          "Create, update, archive, clone, and delete projects, sections, and process templates",
        isWrite: true,
      },
    ],
  },
  {
    title: "Tasks",
    scopes: [
      {
        key: "tasks.read",
        label: "Read your tasks, checklists, recipes, and process guidance",
        isWrite: false,
      },
      {
        key: "tasks.write",
        label:
          "Create, update, move, complete, reopen, and delete tasks; edit checklists, recipes, decision trees, flag confusing steps, and log process errors",
        isWrite: true,
      },
    ],
  },
  {
    title: "Routines",
    scopes: [
      { key: "routines.read", label: "Read your routines and their runs", isWrite: false },
      { key: "routines.write", label: "Create and update routines and routine tasks", isWrite: true },
    ],
  },
  {
    title: "Routine data points",
    scopes: [
      { key: "datapoints.read", label: "Read submitted routine values", isWrite: false },
      { key: "datapoints.write", label: "Submit values for routine data-collection tasks", isWrite: true },
    ],
  },
  {
    title: "Custom data tables",
    scopes: [
      { key: "base.read", label: "Read your custom tables, fields, and records", isWrite: false },
      { key: "base.write", label: "Create custom tables, add fields, and insert/update/delete records", isWrite: true },
    ],
  },
  {
    title: "Reports & Analytics",
    scopes: [
      { key: "reports.read", label: "Read reports, dashboards, and analytics data", isWrite: false },
      { key: "reports.write", label: "Create, edit, and delete reports and widgets", isWrite: true },
    ],
  },
  {
    title: "Get Things Done (Personal)",
    scopes: [
      { key: "gtd.read", label: "Read your personal GTD items, checklists, and priorities", isWrite: false },
      { key: "gtd.write", label: "Create, update, complete, and delete personal GTD items", isWrite: true },
    ],
  },
  {
    title: "Spaces",
    scopes: [
      { key: "space.read", label: "Read spaces, entries, content types, fields, and comments", isWrite: false },
      { key: "space.write", label: "Create entries, update entries, and add comments in spaces", isWrite: true },
    ],
  },
  {
    title: "Pages",
    scopes: [
      { key: "pages.read", label: "Read pages, blocks, versions, and comments", isWrite: false },
      { key: "pages.write", label: "Create, edit, and delete pages and blocks", isWrite: true },
    ],
  },
  {
    title: "Forms",
    scopes: [
      { key: "forms.read", label: "Read forms, fields, submissions, option sources, and export data", isWrite: false },
      { key: "forms.write", label: "Create, edit, delete forms; manage fields, rules, submissions, and automations", isWrite: true },
    ],
  },
  {
    title: "Calendars",
    scopes: [
      { key: "calendar.read", label: "Read sub-calendars, events, access grants, and run the master-calendar query", isWrite: false },
      { key: "calendar.write", label: "Create / update / delete sub-calendars + events, manage access grants, link entities (project / process / GTD / routine) to calendars", isWrite: true },
    ],
  },
  {
    title: "Apps (Composable)",
    scopes: [
      { key: "apps.read", label: "Read apps, components, wires, instances, and templates", isWrite: false },
      { key: "apps.write", label: "Create / edit / delete apps + components + wires + instances; install app templates", isWrite: true },
    ],
  },
  {
    title: "Teams",
    scopes: [
      { key: "teams.read", label: "Read teams and team membership", isWrite: false },
      { key: "teams.write", label: "Create / update / delete teams; add and remove team members", isWrite: true },
    ],
  },
  {
    title: "Diagrams",
    scopes: [
      { key: "diagrams.read", label: "See whiteboards, their shapes, connections, drawio XML, and exported images", isWrite: false },
      { key: "diagrams.write", label: "Create whiteboards in pages or in the workspace library, add and edit shapes and connections, replace drawio XML and append pages, run auto-layout, manage embeds and library permissions, delete diagrams", isWrite: true },
    ],
  },
];

const KNOWN_SCOPES = SCOPE_GROUPS.flatMap((g) => g.scopes.map((s) => s.key));

/**
 * Informational mapping of Process Management capabilities to the scopes
 * that grant them. Process Management is built on top of projects + tasks,
 * so it does not introduce new scopes — but the consent UI still surfaces
 * the capabilities so users can see exactly what they're authorizing.
 */
const PROCESS_CAPABILITIES: Array<{ label: string; scope: string; isWrite: boolean }> = [
  { label: "List process templates and read dashboards", scope: "projects.read", isWrite: false },
  { label: "Read recipes, checklists, decision trees, and template links", scope: "tasks.read", isWrite: false },
  { label: "Mark a project as a process template", scope: "projects.write", isWrite: true },
  { label: "Update cadence, owner team, responsible user, SLA", scope: "projects.write", isWrite: true },
  { label: "Clone a process template into a new running instance", scope: "projects.write", isWrite: true },
  { label: "Archive or unmark a process template", scope: "projects.write", isWrite: true },
  { label: "Edit recipe, quick notes, and template links on tasks", scope: "tasks.write", isWrite: true },
  { label: "Add, remove, and toggle checklist items (incl. mandatory flag)", scope: "tasks.write", isWrite: true },
  { label: "Flag confusing checklist items", scope: "tasks.write", isWrite: true },
  { label: "Reopen tasks with categorized error reasons", scope: "tasks.write", isWrite: true },
];

const SCOPE_LABELS: Record<string, string> = Object.fromEntries(
  SCOPE_GROUPS.flatMap((g) => g.scopes.map((s) => [s.key, s.label])),
);

export default function OAuthAuthorizePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isLoaded, isSignedIn } = useAuth();
  // Per-session: each fresh OAuth flow starts with personal workspaces
  // hidden — Q2 in feature 060 clarify session. State is local and not
  // persisted anywhere, so a refresh resets it to off.
  const [showPersonal, setShowPersonal] = useState(false);
  const { data: workspacesData, refetch: refetchWorkspaces } = useWorkspaces();
  const allWorkspaces = (workspacesData ?? []) as Workspace[];
  const workspaces = showPersonal
    ? allWorkspaces
    : allWorkspaces.filter((w) => !w.isPersonal);
  const { data: companies = [] } = useMyCompanies();

  // Group workspaces by Company so users with multiple Companies can scan
  // the picker easily. Workspaces whose Company isn't in the user's list
  // (rare, e.g. agency-only access) collapse into an "Other" group.
  const groupedWorkspaces = (() => {
    const byCompany: Record<string, Workspace[]> = {};
    for (const ws of workspaces) {
      const key = ws.companyId ?? "_other";
      (byCompany[key] ||= []).push(ws);
    }
    const groups: Array<{ companyName: string; workspaces: Workspace[] }> = [];
    for (const c of companies) {
      if (byCompany[c.id]?.length) {
        groups.push({ companyName: c.name, workspaces: byCompany[c.id]! });
        delete byCompany[c.id];
      }
    }
    for (const ws of Object.values(byCompany).flat()) {
      const last = groups[groups.length - 1];
      if (last && last.companyName === "Other") last.workspaces.push(ws);
      else groups.push({ companyName: "Other", workspaces: [ws] });
    }
    return groups;
  })();

  // Refresh the workspace list every time the page is opened so newly-created
  // workspaces show up without needing a hard reload.
  useEffect(() => {
    void refetchWorkspaces();
  }, [refetchWorkspaces]);

  const params = Object.fromEntries(searchParams.entries());
  const clientId = params["client_id"] ?? "";
  const redirectUri = params["redirect_uri"] ?? "";
  const state = params["state"] ?? "";
  const requestedScopesRaw = params["scope"] ?? "";
  const codeChallenge = params["code_challenge"] ?? "";
  const codeChallengeMethod = params["code_challenge_method"] ?? "";

  // Feature 077 — fetch the registered client's metadata (name + detected
  // tool profile). Unknown/disabled clients 404 and silently fall back to
  // "full"; the consent POST re-validates everything anyway.
  const { data: clientInfo } = useQuery<OAuthClientInfo>({
    queryKey: ["oauth-client-info", clientId],
    queryFn: () =>
      api.get<OAuthClientInfo>(
        `/oauth/client-info?client_id=${encodeURIComponent(clientId)}`,
      ),
    enabled: clientId.length > 0,
    retry: false,
  });

  // The user's explicit profile choice; null until they touch the control,
  // so a late-arriving fetch never clobbers a choice made in the interim.
  const [chosenToolProfile, setChosenToolProfile] = useState<ToolProfile | null>(null);
  const toolProfile: ToolProfile =
    chosenToolProfile ?? clientInfo?.detectedToolProfile ?? "full";

  const requestedScopes = requestedScopesRaw
    .split(/\s+/)
    .filter(Boolean)
    .filter((s) => KNOWN_SCOPES.includes(s));

  // Multi-workspace policy (feature 060):
  // Users select any subset of their workspaces, plus decide whether
  // workspaces they create AFTER this consent are auto-included. Default:
  // every currently visible workspace selected, future workspaces NOT
  // auto-included (safer default).
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<Set<string>>(
    new Set(),
  );
  const [allowFutureWorkspaces, setAllowFutureWorkspaces] = useState(false);
  const [grantedScopes, setGrantedScopes] = useState<Set<string>>(
    new Set(requestedScopes),
  );
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (selectedWorkspaceIds.size === 0 && workspaces.length > 0) {
      setSelectedWorkspaceIds(new Set(workspaces.map((w) => w.id)));
    }
  }, [selectedWorkspaceIds.size, workspaces]);

  const toggleWorkspace = (id: string) => {
    setSelectedWorkspaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Redirect unauthenticated users to sign in first.
  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      const here = window.location.pathname + window.location.search;
      router.push(`/sign-in?redirect_url=${encodeURIComponent(here)}`);
    }
  }, [isLoaded, isSignedIn, router]);

  if (!isLoaded || !isSignedIn) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-bg">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  // The redirect_uri is checked before anything is shown to click: a script
  // address (javascript:, data:, …) must never reach Cancel or Approve.
  if (
    !clientId ||
    !redirectUri ||
    allowedOAuthRedirect(redirectUri) === null ||
    !state ||
    !codeChallenge ||
    codeChallengeMethod !== "S256"
  ) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-bg p-6">
        <div className="max-w-md text-center">
          <ShieldAlert size={32} className="mx-auto text-danger mb-3" />
          <h1 className="text-lg font-semibold text-text mb-2">Invalid authorization request</h1>
          <p className="text-sm text-text-muted">
            The OAuth parameters from your AI assistant are missing or malformed. Please restart the
            connection flow from inside the assistant.
          </p>
        </div>
      </div>
    );
  }

  const toggleScope = (scope: string) => {
    setGrantedScopes((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) next.delete(scope);
      else next.add(scope);
      return next;
    });
  };

  const handleApprove = async () => {
    if (selectedWorkspaceIds.size === 0 && !allowFutureWorkspaces) {
      setErr("Select at least one workspace, or enable access to future workspaces.");
      return;
    }
    if (grantedScopes.size === 0) {
      setErr("At least one scope must be granted.");
      return;
    }
    setErr(null);
    setSubmitting(true);
    try {
      // Translate the two UI controls into the include/exclude policy stored
      // on AssistantConnection:
      //   - allowFuture=OFF → mode="include", ids = selected workspaces
      //   - allowFuture=ON  → mode="exclude", ids = unselected workspaces
      //                       (so future workspaces fall into "not excluded")
      const allIds = workspaces.map((w) => w.id);
      const workspacePolicyMode: "include" | "exclude" = allowFutureWorkspaces
        ? "exclude"
        : "include";
      const workspacePolicyIds = allowFutureWorkspaces
        ? allIds.filter((id) => !selectedWorkspaceIds.has(id))
        : [...selectedWorkspaceIds];
      // Pick a sensible default workspace for back-compat with anything that
      // still reads connection.workspaceId directly.
      const defaultWorkspaceId =
        [...selectedWorkspaceIds][0] ?? allIds[0] ?? "";

      const result = await api.post<{ redirectUrl: string }>(
        "/internal/oauth-consent",
        {
          clientId,
          redirectUri,
          state,
          scopes: [...grantedScopes],
          workspaceId: defaultWorkspaceId,
          workspacePolicyMode,
          workspacePolicyIds,
          // Feature 077 — the profile choice shown on the consent screen
          // (detected default or user override). Listing profile only.
          toolProfile,
          codeChallenge,
          codeChallengeMethod,
        },
      );
      // Followed only when it passes the same check as the redirect_uri.
      const next = allowedOAuthRedirect(result.redirectUrl);
      if (next === null) {
        setErr("The assistant's return address is not allowed. Restart the connection from inside the assistant.");
        setSubmitting(false);
        return;
      }
      assignLocation(next.toString());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to complete consent");
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    const redirect = allowedOAuthRedirect(redirectUri);
    if (redirect === null) return;
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("state", state);
    assignLocation(redirect.toString());
  };

  const vendor =
    clientInfo?.clientName
    ?? (clientId.includes("claude") ? "Claude"
    : clientId.includes("chatgpt") ? "ChatGPT"
    : "An AI assistant");

  return (
    <div className="flex items-center justify-center min-h-screen bg-bg p-6">
      <div className="max-w-lg w-full bg-surface border border-border rounded-2xl p-8 shadow-2xl">
        <h1 className="text-xl font-semibold text-text mb-1">
          Connect {vendor} to TellZM
        </h1>
        <p className="text-sm text-text-muted mb-4">
          {vendor} is requesting access to act on your behalf in your selected workspaces.
        </p>

        {/* Phishing safeguard — show the redirect_uri host so a user can spot
            a crafted "evil.com/rest/oauth2-credential/callback" before approving. */}
        {(() => {
          let host = "";
          let isN8nCallback = false;
          try {
            const u = new URL(redirectUri);
            host = u.host;
            isN8nCallback = u.pathname.replace(/\/$/, "") === "/rest/oauth2-credential/callback";
          } catch {
            host = redirectUri;
          }
          const KNOWN_HOSTS = ["claude.ai", "chatgpt.com", "chat.openai.com"];
          const isKnownVendor = KNOWN_HOSTS.some((h) => host === h || host.endsWith("." + h));
          return (
            <div
              className={`mb-6 p-3 rounded-lg border flex items-start gap-2.5 ${
                isKnownVendor
                  ? "border-border bg-surface-2/40"
                  : "border-warning/40 bg-warning/5"
              }`}
            >
              <ShieldAlert
                size={16}
                className={`shrink-0 mt-0.5 ${isKnownVendor ? "text-text-muted" : "text-warning"}`}
              />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-0.5">
                  Tokens will be sent to
                </div>
                <div className="text-sm text-text font-mono break-all">{host}</div>
                {!isKnownVendor && (
                  <p className="text-[11px] text-text-muted mt-1.5 leading-snug">
                    {isN8nCallback
                      ? "This is an n8n-style callback. Confirm this host is YOUR n8n instance before approving. If you didn't start this flow from your own n8n, click Cancel."
                      : "This host doesn't look like a known assistant or n8n install. Only proceed if you recognize it."}
                  </p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Workspace picker — multi-select with future-workspace policy */}
        <div className="mb-5">
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-text-muted uppercase tracking-wider">
              Workspaces ({selectedWorkspaceIds.size} of {workspaces.length})
            </label>
            <div className="flex items-center gap-3 text-[11px] text-text-muted">
              <button
                type="button"
                onClick={() =>
                  setSelectedWorkspaceIds(new Set(workspaces.map((w) => w.id)))
                }
                className="hover:text-accent transition-colors"
              >
                Select all
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() => setSelectedWorkspaceIds(new Set())}
                className="hover:text-accent transition-colors"
              >
                Clear
              </button>
              <span>·</span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showPersonal}
                  onChange={(e) => setShowPersonal(e.target.checked)}
                  className="size-3 accent-accent"
                />
                Personal
              </label>
            </div>
          </div>
          <div className="max-h-56 overflow-y-auto border border-border rounded-md bg-bg">
            {groupedWorkspaces.map((g) => (
              <div key={g.companyName}>
                <div className="px-3 py-1.5 text-[10px] font-semibold text-text-muted uppercase tracking-wider bg-surface-2/40 border-b border-border sticky top-0">
                  {g.companyName}
                </div>
                {g.workspaces.map((w) => {
                  const checked = selectedWorkspaceIds.has(w.id);
                  return (
                    <label
                      key={w.id}
                      className="flex items-center gap-2.5 px-3 py-1.5 text-sm text-text hover:bg-surface-2/50 cursor-pointer border-b border-border/30 last:border-b-0"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleWorkspace(w.id)}
                        className="size-3.5 accent-accent"
                      />
                      <span className="flex-1">{w.name}</span>
                      {w.isPersonal && (
                        <span className="text-[9px] font-semibold uppercase tracking-wider text-text-muted bg-surface-2 border border-border px-1.5 py-0.5 rounded">
                          Personal
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
          <label className="flex items-start gap-2 mt-2 cursor-pointer">
            <input
              type="checkbox"
              checked={allowFutureWorkspaces}
              onChange={(e) => setAllowFutureWorkspaces(e.target.checked)}
              className="mt-0.5 size-3.5 accent-accent"
            />
            <div className="text-[11px] text-text-muted leading-snug">
              <span className="text-text">Auto-include workspaces I create later</span>
              <br />
              When off (default), only the workspaces you select above are
              reachable — new workspaces stay private until you re-authorize.
              When on, the assistant gets access to every workspace except the
              ones you explicitly unchecked.
            </div>
          </label>
        </div>

        {/* Tool profile (feature 077) — which tool set this connection lists.
            The profile only changes listing; both options reach every tool
            the scopes above grant, under the same permissions. */}
        <div className="mb-5">
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-text-muted uppercase tracking-wider">
              Tool profile
            </label>
            {chosenToolProfile === null && clientInfo?.detectedToolProfile === "agent" && (
              <span className="text-[10px] font-semibold uppercase tracking-wider text-accent bg-accent/10 border border-accent/30 px-1.5 py-0.5 rounded">
                Detected
              </span>
            )}
          </div>
          <div className="space-y-2">
            {(
              [
                {
                  key: "agent" as ToolProfile,
                  title: "Agent",
                  desc: "Slim — lists only 4 tools (whoami, query, batch, describe_tools) that dispatch to everything you grant. Cuts per-call token overhead by ~95%. Best for coding agents like Claude Code.",
                },
                {
                  key: "full" as ToolProfile,
                  title: "Full",
                  desc: "Lists every tool you grant, directly, exactly as before.",
                },
              ]
            ).map((opt) => {
              const selected = toolProfile === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setChosenToolProfile(opt.key)}
                  className={`w-full text-left flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${
                    selected
                      ? "border-accent/50 bg-accent/5"
                      : "border-border hover:bg-surface-2"
                  }`}
                >
                  <span
                    className={`mt-0.5 size-4 rounded-full border flex items-center justify-center shrink-0 ${
                      selected ? "border-accent" : "border-border"
                    }`}
                  >
                    {selected && <span className="size-2 rounded-full bg-accent" />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-text">{opt.title}</div>
                    <div className="text-[11px] text-text-muted mt-0.5 leading-snug">
                      {opt.desc}
                    </div>
                  </div>
                  {selected && <Check size={14} className="text-accent shrink-0 mt-1" />}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-text-muted mt-2">
            Both profiles can reach the same tools with the same permissions —
            this only changes which tools are listed up front. You can switch
            later in Settings → AI Assistants.
          </p>
        </div>

        {/* Scopes */}
        <div className="mb-5">
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-text-muted uppercase tracking-wider">
              Permissions
            </label>
            <div className="flex items-center gap-3 text-[11px] text-text-muted">
              <button
                type="button"
                onClick={() => setGrantedScopes(new Set(KNOWN_SCOPES))}
                className="hover:text-accent transition-colors"
              >
                Grant all
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() =>
                  setGrantedScopes(
                    new Set(
                      KNOWN_SCOPES.filter((k) => k.endsWith(".read")),
                    ),
                  )
                }
                className="hover:text-accent transition-colors"
              >
                Read-only
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() => setGrantedScopes(new Set())}
                className="hover:text-accent transition-colors"
              >
                Clear
              </button>
            </div>
          </div>
          <p className="text-[11px] text-text-muted mb-3">
            Toggle any combination. {vendor} requested{" "}
            <strong>{requestedScopes.length}</strong> of{" "}
            <strong>{KNOWN_SCOPES.length}</strong> scopes — you can grant more or fewer.
          </p>
          <div className="space-y-4">
            {SCOPE_GROUPS.map((group) => (
              <div key={group.title}>
                <div className="text-[11px] font-semibold text-text uppercase tracking-wider mb-1.5">
                  {group.title}
                </div>
                <div className="space-y-2">
                  {group.scopes.map(({ key: scope, label, isWrite }) => {
                    const granted = grantedScopes.has(scope);
                    const wasRequested = requestedScopes.includes(scope);
                    return (
                      <label
                        key={scope}
                        className={`flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${
                          granted
                            ? "border-accent/50 bg-accent/5"
                            : "border-border hover:bg-surface-2"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={granted}
                          onChange={() => toggleScope(scope)}
                          className="mt-0.5 h-4 w-4 rounded border-border accent-accent"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm text-text flex items-center gap-2">
                            {label}
                            {isWrite && (
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-warning bg-warning/10 border border-warning/30 px-1.5 py-0.5 rounded">
                                Write
                              </span>
                            )}
                            {!wasRequested && (
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-text-muted bg-surface-2 border border-border px-1.5 py-0.5 rounded">
                                Optional
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-text-muted mt-0.5 font-mono">
                            {scope}
                          </div>
                        </div>
                        {granted && (
                          <Check size={14} className="text-accent shrink-0 mt-1" />
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Process Management — informational, governed by tasks.* + projects.* */}
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text uppercase tracking-wider mb-1.5">
                <Workflow size={11} className="text-accent" />
                Process Management
              </div>
              <div className="border border-border rounded-lg p-3 bg-surface-2/30 space-y-1.5">
                <p className="text-[11px] text-text-muted mb-2">
                  Process Management capabilities are governed by the projects and tasks scopes
                  above — granting <span className="font-mono text-text">projects.write</span>{" "}
                  and <span className="font-mono text-text">tasks.write</span> unlocks the full
                  process workflow for the assistant.
                </p>
                {PROCESS_CAPABILITIES.map((cap, i) => {
                  const granted = grantedScopes.has(cap.scope);
                  return (
                    <div
                      key={i}
                      className="flex items-start gap-2 text-[12px]"
                      title={`Granted via ${cap.scope}`}
                    >
                      {granted ? (
                        <Check size={12} className="text-success shrink-0 mt-0.5" />
                      ) : (
                        <X size={12} className="text-text-muted shrink-0 mt-0.5 opacity-50" />
                      )}
                      <span className={granted ? "text-text" : "text-text-muted"}>
                        {cap.label}
                      </span>
                      {cap.isWrite && (
                        <span className="text-[9px] font-semibold uppercase tracking-wider text-warning bg-warning/10 border border-warning/30 px-1 py-0 rounded shrink-0">
                          W
                        </span>
                      )}
                      <span className="ml-auto font-mono text-[10px] text-text-muted shrink-0">
                        {cap.scope}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Warning */}
        <div className="mb-6 p-3 bg-warning/10 border border-warning/30 rounded-lg flex gap-2">
          <ShieldAlert size={16} className="text-warning shrink-0 mt-0.5" />
          <p className="text-xs text-text">
            This assistant will act <strong>as you</strong> in the selected workspaces. It can see
            and modify the same data you can. You can revoke access at any time from Settings →
            AI Assistants.
          </p>
        </div>

        {err && (
          <div className="mb-4 text-xs text-danger">{err}</div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleCancel}
            disabled={submitting}
            className="px-4 py-2 text-sm text-text-muted hover:text-text disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleApprove()}
            disabled={submitting}
            className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50 transition-colors"
          >
            {submitting ? (
              <>
                <Loader2 size={14} className="animate-spin" /> Approving…
              </>
            ) : (
              "Approve"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
