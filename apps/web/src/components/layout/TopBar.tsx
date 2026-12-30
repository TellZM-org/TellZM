"use client";

import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useSignOut, useUser } from "@edition/auth";
import { Share2, ChevronRight, Menu, Database, LayoutGrid, Plug, Settings, Shield, Tag, Play, Building2, Check, CloudDownload, Trash2 } from "lucide-react";
import { useActiveCompany } from "../../hooks/useActiveCompany";
import { useIsGuest, useWorkspaces } from "../../hooks/useWorkspace";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { HelpMenu } from "./HelpMenu";
import { NotificationCenter } from "./NotificationCenter";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { api } from "../../lib/api-client";
import { useState, useEffect, useRef } from "react";
import { StartProcessPalette } from "../process/StartProcessPalette";
import { ThemeSwitcherItems } from "../theme/ThemeSwitcher";
import { parseRoute } from "../../lib/route-segments";
import { product } from "@edition/product";
import { AboutDialog } from "./AboutDialog";
import { confirmDiscardingUnsavedWork } from "../../lib/unsaved-work";

const VIEW_TABS = [
  { label: "Board", slug: "board" },
  { label: "List", slug: "list" },
  { label: "Table", slug: "table" },
  { label: "Timeline", slug: "timeline" },
  { label: "Calendar", slug: "calendar" },
  { label: "Pages", slug: "pages" },
];

/** The project in the address, with or without the company in front: where its views start, and the one that is open. */
function openProjectView(pathname: string): { base: string; currentView: string } | null {
  const { companyPrefix, workspaceSlug, rest } = parseRoute(pathname);
  const [module, projectId, currentView] = rest;
  if (module !== "projects" || !projectId || !currentView) return null;
  return { base: `${companyPrefix ? `/${companyPrefix}` : ""}/${workspaceSlug}/projects/${projectId}`, currentView };
}

// Friendly labels for the second URL segment ("module" parent in the breadcrumb).
// Falls back to a Title-Cased version of the slug for any segment not listed.
const MODULE_LABELS: Record<string, string> = {
  all: "All Work",
  apps: "Apps",
  calendar: "Calendar",
  data: "Data Tables",
  forms: "Forms",
  formulas: "Formulas",
  grid: "Bucket Grid",
  gtd: "GTD",
  integrations: "Integrations",
  pages: "Pages",
  portals: "Portals",
  processes: "Processes",
  "process-checklists": "Process Checklists",
  "process-checklist-runs": "Process Checklists",
  projects: "Projects",
  radar: "Weekly Radar",
  reports: "Reports",
  routines: "Routines",
  settings: "Settings",
  spaces: "Spaces",
  teams: "Teams",
  templates: "Templates",
  wiki: "Wiki",
  workflows: "Workflows",
  apis: "APIs",
};

/** Leaf URL segments (settings tabs, etc.) with fixed labels. */
const SEGMENT_LABELS: Record<string, string> = {
  "mcp-access": "MCP access",
};

function humanize(seg: string): string {
  if (SEGMENT_LABELS[seg]) return SEGMENT_LABELS[seg];
  return seg
    .split("-")
    .map((s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s))
    .join(" ");
}

function moduleLabel(seg: string | undefined): string {
  if (!seg) return "";
  return MODULE_LABELS[seg] ?? humanize(seg);
}

type Crumb = { label: string; href?: string; truncate?: boolean };

export function TopBar() {
  const pathname = usePathname();
  const router = useRouter();
  const signOut = useSignOut();
  const [aboutOpen, setAboutOpen] = useState(false);
  const accountMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const { user } = useUser();
  const { companies, active: activeCompany, setActive: setActiveCompany } = useActiveCompany();
  const { data: allWorkspaces = [] } = useWorkspaces();

  // Switch active Company and navigate to its first workspace if the
  // currently-routed workspace doesn't belong to the new Company.
  function switchCompany(companyId: string) {
    setActiveCompany(companyId);
    const currentSlug = parseRoute(pathname).workspaceSlug;
    const current = allWorkspaces.find((w) => w.slug === currentSlug);
    if (!current || current.companyId !== companyId) {
      const targetCompany = companies.find((c) => c.id === companyId);
      const first = allWorkspaces.find((w) => w.companyId === companyId);
      if (targetCompany && first) router.push(`/${targetCompany.slug}/${first.slug}`);
    }
  }
  const projectView = openProjectView(pathname);

  const { data: meData } = useQuery({
    queryKey: ["me-admin"],
    queryFn: () => api.get<{ isSystemAdmin?: boolean }>("/users/me"),
    staleTime: 300_000,
  });
  const isSystemAdmin = meData?.isSystemAdmin === true;

  // Extract breadcrumb parts. URL can be either:
  //   /<workspaceSlug>/<module>/...                 (legacy)
  //   /<companySlug>/<workspaceSlug>/<module>/...   (company-prefixed; middleware rewrites internally)
  // parseRoute tells the two apart by shape, the same way the middleware does.
  // parseRoute owns the third URL shape this used to miss: an app-level route
  // like /companies/... or /profile carries no workspace slug at all. Reading
  // parts[0] as the workspace there produced links such as /companies/settings,
  // which redirects to /companies/settings/settings/general.
  const { companyPrefix, workspaceSlug, rest } = parseRoute(pathname);
  const parts = workspaceSlug ? [workspaceSlug, ...rest] : [];
  const moduleSeg = parts[1];

  // Resolve the Company that owns the *currently routed* workspace (not
  // necessarily the active Company) so the breadcrumb reflects where the
  // user actually is. Falls back: company prefix in URL → active Company →
  // null (on top-level routes like /profile).
  const currentWorkspace = allWorkspaces.find((w) => w.slug === workspaceSlug);
  const breadcrumbCompany =
    (currentWorkspace && companies.find((c) => c.id === currentWorkspace.companyId)) ||
    (companyPrefix ? companies.find((c) => c.slug === companyPrefix) : null) ||
    activeCompany ||
    null;
  // Slug used to build outbound /<companySlug>/<workspaceSlug>/... URLs.
  const companySlug = breadcrumbCompany?.slug ?? companyPrefix ?? "";

  // The workspace's trash for those who look after it, everyone else's own.
  const { hasCapability } = useMyCapabilities(currentWorkspace?.id);
  const trashHref = hasCapability("manage_deleted_items")
    ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/deleted`
    : "/deleted-items";

  // Lazy entity fetches — only fire when the URL pattern matches a known
  // entity-detail route. Each query returns null when out of scope.
  const projectId =
    moduleSeg === "projects" && parts[2] && parts[2] !== "templates" ? parts[2] : null;
  const { data: projectMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-project", projectId],
    queryFn: () =>
      projectId ? api.get<{ id: string; name: string }>(`/projects/${projectId}`) : Promise.resolve(null),
    enabled: !!projectId,
    staleTime: 60_000,
  });

  const appSlug = moduleSeg === "apps" && parts[2] && parts[2] !== "builder" ? parts[2] : null;
  const { data: workspacesList } = useQuery<Array<{ id: string; slug: string }> | null>({
    queryKey: ["breadcrumb-workspaces"],
    queryFn: () =>
      api.get<Array<{ id: string; slug: string }>>("/workspaces").catch(() => null),
    enabled: !!appSlug,
    staleTime: 5 * 60_000,
  });
  const workspaceIdForApps = workspacesList?.find((w) => w.slug === workspaceSlug)?.id ?? null;
  const isGuest = useIsGuest(workspaceIdForApps ?? undefined);

  // "+ Start" palette — Cmd+Shift+P or click the header button.
  const [startOpen, setStartOpen] = useState(false);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setStartOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  const { data: appsList } = useQuery<Array<{ id: string; slug: string; name: string }> | null>({
    queryKey: ["breadcrumb-apps", workspaceIdForApps],
    queryFn: () =>
      workspaceIdForApps
        ? api
            .get<Array<{ id: string; slug: string; name: string }>>(
              `/workspaces/${workspaceIdForApps}/apps`,
            )
            .catch(() => null)
        : Promise.resolve(null),
    enabled: !!appSlug && !!workspaceIdForApps,
    staleTime: 60_000,
  });
  const appName = appSlug && appsList ? appsList.find((a) => a.slug === appSlug)?.name ?? null : null;

  const pageId = moduleSeg === "pages" && parts[2] && !["hub", "analytics", "publish", "archived"].includes(parts[2]) ? parts[2] : null;
  const { data: pageMeta } = useQuery<{ id: string; title: string } | null>({
    queryKey: ["breadcrumb-page", pageId],
    queryFn: () =>
      pageId ? api.get<{ id: string; title: string }>(`/pages/${pageId}`) : Promise.resolve(null),
    enabled: !!pageId,
    staleTime: 60_000,
  });

  const formId = moduleSeg === "forms" && parts[2] && parts[2] !== "option-sources" ? parts[2] : null;
  const { data: formMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-form", formId],
    queryFn: () =>
      formId ? api.get<{ id: string; name: string }>(`/forms/${formId}`) : Promise.resolve(null),
    enabled: !!formId,
    staleTime: 60_000,
  });

  const spaceId = moduleSeg === "spaces" && parts[2] ? parts[2] : null;
  const { data: spaceMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-space", spaceId],
    queryFn: () =>
      spaceId ? api.get<{ id: string; name: string }>(`/spaces/${spaceId}`) : Promise.resolve(null),
    enabled: !!spaceId,
    staleTime: 60_000,
  });

  // A workflow's crumb is its name (UI-D11). `approvals` is the queue, not a workflow.
  const wikiId = moduleSeg === "wiki" && parts[2] ? parts[2] : null;
  const { data: wikiMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-wiki", wikiId],
    queryFn: () =>
      wikiId ? api.get<{ id: string; name: string }>(`/wikis/${wikiId}`) : Promise.resolve(null),
    enabled: !!wikiId,
    staleTime: 60_000,
  });

  const reportId =
    moduleSeg === "reports" && parts[2] && !["edit", "new", "templates"].includes(parts[2]) ? parts[2] : null;

  const formulaId = moduleSeg === "formulas" && parts[2] && parts[2] !== "new" ? parts[2] : null;
  const { data: formulaMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-formula", formulaId],
    queryFn: () =>
      formulaId ? api.get<{ id: string; name: string }>(`/formulas/${formulaId}`) : Promise.resolve(null),
    enabled: !!formulaId,
    staleTime: 60_000,
  });

  const roleId =
    moduleSeg === "settings" && parts[2] === "roles" && parts[3] && parts[3] !== "audit" && parts[3] !== "new" ? parts[3] : null;
  const settingsWorkspaceId = moduleSeg === "settings" ? currentWorkspace?.id : null;
  const { data: roleMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-role", settingsWorkspaceId, roleId],
    queryFn: () =>
      settingsWorkspaceId && roleId
        ? api.get<{ id: string; name: string }>(`/workspaces/${settingsWorkspaceId}/roles/${roleId}`)
        : Promise.resolve(null),
    enabled: !!settingsWorkspaceId && !!roleId,
    staleTime: 60_000,
  });
  const { data: reportMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-report", reportId],
    queryFn: () =>
      reportId ? api.get<{ id: string; name: string }>(`/reports/${reportId}`) : Promise.resolve(null),
    enabled: !!reportId,
    staleTime: 60_000,
  });

  const templateId =
    moduleSeg === "templates" && parts[2] && parts[2] !== "gallery" ? parts[2] : null;
  const { data: templateMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-template", templateId],
    queryFn: () =>
      templateId
        ? api.get<{ id: string; name: string }>(`/page-templates/${templateId}`)
        : Promise.resolve(null),
    enabled: !!templateId,
    staleTime: 60_000,
  });

  const workflowId =
    moduleSeg === "workflows" && parts[2] && parts[2] !== "approvals" ? parts[2] : null;
  const { data: workflowMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-workflow", workflowId],
    queryFn: () =>
      workflowId ? api.get<{ id: string; name: string }>(`/workflows/${workflowId}`) : Promise.resolve(null),
    enabled: !!workflowId,
    staleTime: 60_000,
  });

  const dataTableId =
    moduleSeg === "data" && parts[2] && parts[2] !== "gtd" && parts[2] !== "system" ? parts[2] : null;
  const dataViewId = dataTableId && parts[3] ? parts[3] : null;
  const { data: dataTableMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-data-table", dataTableId],
    queryFn: () =>
      dataTableId ? api.get<{ id: string; name: string }>(`/base-tables/${dataTableId}`) : Promise.resolve(null),
    enabled: !!dataTableId,
    staleTime: 60_000,
  });
  const { data: dataViewMeta } = useQuery<{ id: string; name: string } | null>({
    queryKey: ["breadcrumb-data-view", dataViewId],
    queryFn: () =>
      dataViewId ? api.get<{ id: string; name: string }>(`/base-views/${dataViewId}`) : Promise.resolve(null),
    enabled: !!dataViewId,
    staleTime: 60_000,
  });

  // ─── Build crumbs ────────────────────────────────────────────────────
  // Always: workspace → module label (linked) → entity (if any) → leaf segment
  // Skipped when the URL has no module segment (e.g. workspace home).
  const crumbs: Crumb[] = [];
  if (moduleSeg) {
    const moduleListHref =
      moduleSeg === "process-checklist-runs" || moduleSeg === "process-checklists"
        ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/process-checklists`
        : `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/${moduleSeg}`;
    crumbs.push({ label: moduleLabel(moduleSeg), href: moduleListHref });

    if (moduleSeg === "projects" && projectId) {
      crumbs.push({
        label: projectMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${projectId}`,
        truncate: true,
      });
      if (parts[3]) {
        crumbs.push({ label: humanize(parts[3]) });
      }
    } else if (moduleSeg === "apps" && appSlug) {
      crumbs.push({
        label: appName ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${appSlug}`,
        truncate: true,
      });
      if (parts[3] === "builder") {
        crumbs.push({ label: "Builder" });
      } else if (parts[3]) {
        // instance id → opaque, just show "Instance" until the page loads its name
        crumbs.push({ label: "Instance", truncate: true });
      }
    } else if (moduleSeg === "pages" && pageId) {
      crumbs.push({
        label: pageMeta?.title ?? "…",
        truncate: true,
      });
    } else if (moduleSeg === "pages" && parts[2]) {
      // pages/hub | pages/analytics | pages/publish
      crumbs.push({ label: humanize(parts[2]) });
    } else if (moduleSeg === "forms" && formId) {
      crumbs.push({
        label: formMeta?.name ?? "…",
        truncate: true,
      });
    } else if (moduleSeg === "forms" && parts[2] === "option-sources") {
      crumbs.push({ label: "Option Sources" });
    } else if (moduleSeg === "spaces" && spaceId) {
      crumbs.push({
        label: spaceMeta?.name ?? "…",
        truncate: true,
      });
    } else if (moduleSeg === "process-checklists") {
      if (parts[2]) {
        crumbs.push({ label: "Template", truncate: true });
      }
    } else if (moduleSeg === "process-checklist-runs") {
      if (parts[2]) {
        crumbs.push({ label: "Run", truncate: true });
      }
    } else if (moduleSeg === "processes" && parts[2]) {
      // processes/templates | processes/instances | processes/library | processes/drafts | …
      crumbs.push({ label: humanize(parts[2]), href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/${parts[2]}` });
      if (parts[3]) {
        crumbs.push({ label: "Detail", truncate: true });
      }
    } else if (moduleSeg === "wiki" && wikiId) {
      crumbs.push({
        label: wikiMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/wiki/${wikiId}`,
        truncate: true,
      });
    } else if (moduleSeg === "reports" && reportId) {
      crumbs.push({
        label: reportMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/reports/${reportId}/edit`,
        truncate: true,
      });
      if (parts[3]) {
        crumbs.push({ label: humanize(parts[3]) });
      }
    } else if (moduleSeg === "reports" && parts[2] === "new") {
      crumbs.push({ label: "New report" });
    } else if (moduleSeg === "formulas" && formulaId) {
      crumbs.push({ label: formulaMeta?.name ?? "…", truncate: true });
    } else if (moduleSeg === "settings" && parts[2] === "roles" && roleId) {
      crumbs.push({
        label: "Roles",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles`,
      });
      crumbs.push({ label: roleMeta?.name ?? "…", truncate: true });
    } else if (moduleSeg === "templates" && templateId) {
      crumbs.push({
        label: templateMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/templates/${templateId}`,
        truncate: true,
      });
    } else if (moduleSeg === "templates" && parts[2] === "gallery") {
      crumbs.push({ label: "Gallery" });
    } else if (moduleSeg === "workflows" && workflowId) {
      crumbs.push({
        label: workflowMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/workflows/${workflowId}`,
        truncate: true,
      });
      if (parts[3]) {
        crumbs.push({ label: humanize(parts[3]) });
      }
    } else if (moduleSeg === "data" && dataTableId) {
      crumbs.push({
        label: dataTableMeta?.name ?? "…",
        href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data/${dataTableId}`,
        truncate: true,
      });
      if (dataViewId) {
        crumbs.push({ label: dataViewMeta?.name ?? "…", truncate: true });
      }
    } else if (parts.length > 2) {
      const leaf = parts[parts.length - 1]!;
      const label = /^c[a-z0-9]{20,}$/i.test(leaf) ? "…" : humanize(leaf);
      crumbs.push({ label });
    }
  }

  return (
    // The views of a project have a line of their own until the window is wide enough for one line.
    <header className="min-h-12 shrink-0 border-b border-border bg-surface flex flex-wrap items-center gap-x-3 px-4 xl:flex-nowrap">
      {/* Mobile hamburger + Breadcrumb; a long breadcrumb scrolls and does not push the actions out of the window. */}
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap text-sm [scrollbar-width:none]">
        <button
          type="button"
          className="md:hidden p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors mr-1"
          onClick={() => {
            const toggle = (window as unknown as Record<string, unknown>).__toggleMobileSidebar;
            if (typeof toggle === "function") (toggle as () => void)();
          }}
          aria-label="Toggle menu"
          data-guide="open-menu"
        >
          <Menu size={18} />
        </button>
        {breadcrumbCompany && (
          <>
            <Link
              href={`/companies/${breadcrumbCompany.slug}/settings/general`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-text-muted hover:text-text rounded transition-colors"
              title={`Company: ${breadcrumbCompany.name}`}
            >
              <Building2 size={12} />
              <span className="max-w-[140px] truncate">{breadcrumbCompany.name}</span>
            </Link>
            {workspaceSlug && <ChevronRight size={14} className="shrink-0 text-text-muted" />}
          </>
        )}
        {/* Company-prefixed like every other crumb. This one alone built
            `/<workspace>` with no prefix — which still resolves via the legacy
            shape, so it was not a 404, but it was the only link here that
            disagreed with the rest and would break the moment legacy URLs stop
            being served. */}
        <Link
          href={
            workspaceSlug
              ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}`
              : "#"
          }
          className="text-text-muted hover:text-text transition-colors"
          title={currentWorkspace?.name ?? workspaceSlug}
        >
          {currentWorkspace?.name || workspaceSlug || "Workspace"}
        </Link>
        {crumbs.map((c, i) => {
          const isLast = i === crumbs.length - 1;
          const className = `${isLast ? "text-text font-medium" : "text-text-muted hover:text-text"} ${c.truncate ? "truncate max-w-[240px]" : "capitalize"} transition-colors`;
          return (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight size={14} className="shrink-0 text-text-muted" />
              {c.href && !isLast ? (
                <Link href={c.href} className={className} title={c.label}>
                  {c.label}
                </Link>
              ) : (
                <span className={className} title={c.label}>
                  {c.label}
                </span>
              )}
            </span>
          );
        })}
      </div>

      {/* Center: View tabs (only show in project context) */}
      {projectView && (
        <nav aria-label="Views of the project" className="order-last w-full overflow-x-auto pb-2 [scrollbar-width:none] xl:order-none xl:w-auto xl:pb-0">
          <div className="flex w-fit items-center gap-1 bg-surface-2 rounded-lg p-0.5" data-guide="project-views">
            {VIEW_TABS.map((tab) => {
              const isActive = projectView.currentView === tab.slug;
              return (
                <Link
                  key={tab.slug}
                  href={`${projectView.base}/${tab.slug}`}
                  aria-current={isActive ? "page" : undefined}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors no-underline ${
                    isActive
                      ? "bg-surface text-text shadow-sm"
                      : "text-text-muted hover:text-text"
                  }`}
                >
                  {tab.label}
                </Link>
              );
            })}
          </div>
        </nav>
      )}

      {/* Right: Actions */}
      <div className="flex h-12 shrink-0 items-center gap-2">
        {workspaceIdForApps && (
          <button
            type="button"
            onClick={() => setStartOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-text-muted hover:text-text hover:bg-surface-2 border border-border transition-colors"
            title="Start a process (Cmd+Shift+P)"
          >
            <Play size={12} /> Start
          </button>
        )}
        {workspaceIdForApps && workspaceSlug && (
          <StartProcessPalette
            workspaceId={workspaceIdForApps}
            workspaceSlug={workspaceSlug}
            open={startOpen}
            onClose={() => setStartOpen(false)}
          />
        )}
        {workspaceSlug && (
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/members`}
            className="p-2 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            title="Invite members"
          >
            <Share2 size={16} />
          </Link>
        )}
        {/* On a phone the side menu, with its Help, is closed. */}
        <HelpMenu look="icon" side="bottom" className="md:hidden" />
        <NotificationCenter />
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              ref={accountMenuTriggerRef}
              type="button"
              aria-label="Your account"
              data-guide="account"
              className="w-7 h-7 rounded-full bg-accent flex items-center justify-center text-white text-xs font-bold"
            >
              {user?.firstName?.charAt(0) ?? user?.email?.charAt(0)?.toUpperCase() ?? "U"}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="w-56 bg-surface border border-border rounded-lg shadow-lg p-1 z-50"
              sideOffset={4}
              align="end"
            >
              <div className="px-2 py-2 border-b border-border mb-1">
                <div className="text-sm font-medium text-text truncate">{user?.fullName ?? "User"}</div>
                <div className="text-xs text-text-muted truncate">{user?.email ?? ""}</div>
              </div>

              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push("/profile")}
              >
                Profile
              </DropdownMenu.Item>

              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push("/my-buckets")}
              >
                <Tag size={14} className="text-text-muted" />
                My Buckets
              </DropdownMenu.Item>

              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push("/account/data")}
              >
                <CloudDownload size={14} className="text-text-muted" />
                Account data
              </DropdownMenu.Item>

              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push("/account/security")}
              >
                <Shield size={14} className="text-text-muted" />
                Account security
              </DropdownMenu.Item>

              {product.severalCompanies && companies.length > 0 && (
                <>
                  <DropdownMenu.Separator className="h-px bg-border my-1" />
                  <div className="px-2 py-1 flex items-center justify-between">
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">Company</span>
                    {activeCompany && (
                      <span className="text-[10px] text-text-muted truncate max-w-[140px]" title={activeCompany.name}>
                        {activeCompany.name}
                      </span>
                    )}
                  </div>
                  {companies.map((c) => {
                    const isActive = activeCompany?.id === c.id;
                    return (
                      <DropdownMenu.Item
                        key={c.id}
                        className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                        onSelect={() => switchCompany(c.id)}
                      >
                        <Building2 size={14} className="text-text-muted" />
                        <span className="flex-1 truncate">{c.name}</span>
                        {isActive && <Check size={14} className="text-accent" />}
                      </DropdownMenu.Item>
                    );
                  })}
                  <DropdownMenu.Item
                    className="flex items-center gap-2 px-2 py-1.5 text-sm text-text-muted rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                    onSelect={() => router.push("/companies")}
                  >
                    <Settings size={14} className="text-text-muted" />
                    Manage Companies…
                  </DropdownMenu.Item>
                </>
              )}

              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <div className="px-2 py-1">
                <span className="text-[10px] text-text-muted uppercase tracking-wider">Workspace</span>
              </div>

              {!isGuest && (
                <DropdownMenu.Item
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                  onSelect={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data`)}
                >
                  <Database size={14} className="text-text-muted" />
                  Data Tables
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/integrations`)}
              >
                <Plug size={14} className="text-text-muted" />
                Integrations
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/templates`)}
              >
                <LayoutGrid size={14} className="text-text-muted" />
                Templates
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push(trashHref)}
              >
                <Trash2 size={14} className="text-text-muted" />
                Trash
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings`)}
              >
                <Settings size={14} className="text-text-muted" />
                Settings
              </DropdownMenu.Item>

              {isSystemAdmin && (
                <>
                  <DropdownMenu.Separator className="h-px bg-border my-1" />
                  <DropdownMenu.Item
                    className="flex items-center gap-2 px-2 py-1.5 text-sm text-danger/70 rounded-md hover:bg-danger/10 cursor-pointer outline-none"
                    onSelect={() => router.push("/admin")}
                  >
                    <Shield size={14} />
                    Admin
                  </DropdownMenu.Item>
                </>
              )}

              {product.offersSource && (
                <>
                  <DropdownMenu.Separator className="h-px bg-border my-1" />
                  <DropdownMenu.Item
                    className="px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                    onSelect={() => setAboutOpen(true)}
                  >
                    About TellZM
                  </DropdownMenu.Item>
                </>
              )}

              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <ThemeSwitcherItems />

              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <DropdownMenu.Item
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-danger rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                onSelect={() => {
                  // A page's text not stored yet: ask before it is lost (the app's question dialog, T102).
                  void (async () => {
                    if (!(await confirmDiscardingUnsavedWork())) return;
                    try {
                      localStorage.removeItem("axon.theme");
                    } catch {
                      // ignore
                    }
                    void signOut({ redirectUrl: "/" });
                  })();
                }}
              >
                Sign out
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} restoreFocusFallbackRef={accountMenuTriggerRef} />
    </header>
  );
}
