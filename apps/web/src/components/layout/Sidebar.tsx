"use client";

import { useState, useCallback, useEffect } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useKeyboardShortcut } from "../../hooks/useKeyboardShortcut";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { LayoutGrid, Zap, Plug, Settings, ChevronRight, ChevronDown, Folder, FolderTree, Shield, RefreshCw, Users, Database, Workflow, Layers, BarChart3, Briefcase, Tag, Radio, ListChecks, Plus, Boxes, FileText, LayoutTemplate, BookOpen, UserCircle, MoreHorizontal, Trash2, Copy, ClipboardList, Calendar, AppWindow, Pen, GitBranch, Inbox, PanelLeftClose, PanelLeftOpen, FlaskConical, HelpCircle, Mail } from "lucide-react";
import { GtdQuickAdd } from "../gtd/GtdQuickAdd";
import { api } from "../../lib/api-client";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { parseRoute } from "../../lib/route-segments";
import { pickDefaultWorkspaceSlug } from "../../lib/last-workspace";
import { useLayoutStore } from "../../stores/layout.store";
import { HELP_LINKS } from "../../lib/help-links";
import { isFeatureHidden } from "../../lib/hidden-features";


type NavItem = {
  icon: typeof Database;
  label: string;
  href: string;
  capability?: string;
};

const NAV_ITEMS: NavItem[] = [
  // Your work (Radar | Items | Activities | All work) — single home for doers.
  { icon: Inbox, label: "Your work", href: "work" },
  { icon: ListChecks, label: "Get Things Done", href: "gtd" },
  { icon: Folder, label: "Projects", href: "projects", capability: "view_projects" },
  { icon: RefreshCw, label: "Routines", href: "routines", capability: "view_routines" },
  { icon: Calendar, label: "Calendar", href: "calendar" },
  { icon: AppWindow, label: "Apps", href: "apps" },
  { icon: ClipboardList, label: "Forms", href: "forms", capability: "view_forms" },
  { icon: Pen, label: "Whiteboards", href: "whiteboards" },
  { icon: GitBranch, label: "Diagrams", href: "diagrams" },
  { icon: Database, label: "Data", href: "data" },
  { icon: FlaskConical, label: "Formulas", href: "formulas", capability: "view_formulas" },
  { icon: BarChart3, label: "Reports", href: "reports", capability: "view_reports" },
  // The library: authors manage processes there, everybody else finds the ones to start.
  { icon: Workflow, label: "Processes", href: "processes/library", capability: "view_processes" },
  { icon: Zap, label: "Workflows", href: "workflows", capability: "manage_workflows" },
];

type SidebarTeam = {
  id: string;
  name: string;
  color: string | null;
};

type ChildLink = {
  id: string;
  componentKey: string | null;
  childProject: { id: string; name: string; color: string | null };
};

type ProjectWithLinks = {
  id: string;
  slug?: string;
  name: string;
  color: string | null;
  childLinks?: ChildLink[];
};

function ProjectItem({ project, isCollapsed, workspaceSlug }: { project: ProjectWithLinks; isCollapsed: boolean; workspaceSlug: string }) {
  const companySlug = useCompanySlug();
  const [isExpanded, setIsExpanded] = useState(false);
  const hasChildren = (project.childLinks?.length ?? 0) > 0;

  return (
    <div>
      <Link
        href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${project.slug ?? project.id}`}
        className="flex items-center gap-1 px-2 py-1.5 rounded-md text-sm text-text hover:bg-surface-2 transition-colors cursor-pointer no-underline"
      >
        {hasChildren && !isCollapsed && (
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setIsExpanded(!isExpanded); }}
            className="p-0.5 text-text-muted hover:text-text"
          >
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
        {!hasChildren && !isCollapsed && <span className="w-5" />}
        <div
          className="w-2 h-2 rounded-sm flex-shrink-0"
          style={{ backgroundColor: project.color ?? "var(--color-accent)" }}
        />
        {!isCollapsed && <span className="truncate">{project.name}</span>}
      </Link>

      {isExpanded && !isCollapsed && project.childLinks && (
        <div className="ml-6 space-y-0.5">
          {project.childLinks.map((link) => (
            <div
              key={link.id}
              className="flex items-center gap-2 px-2 py-1 rounded-md text-xs text-text-muted hover:text-text hover:bg-surface-2 transition-colors cursor-pointer"
            >
              <FolderTree size={12} />
              <span className="truncate">{link.childProject.name}</span>
              {link.componentKey && (
                <span className="ml-auto text-[10px] bg-surface-2 px-1.5 py-0.5 rounded text-text-muted flex-shrink-0">
                  {link.componentKey.split(".").pop()}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type SidebarPage = { id: string; title: string; icon: string | null; status: string; childPages?: SidebarPage[] };

function SidebarPageNode({ page, workspaceSlug, depth }: { page: SidebarPage; workspaceSlug: string; depth: number }) {
  const companySlug = useCompanySlug();
  const [expanded, setExpanded] = useState(false);
  const pathname = usePathname();
  const isActive = pathname?.includes(`/pages/${page.id}`);
  const hasChildren = (page.childPages?.length ?? 0) > 0;

  return (
    <div>
      <div
        className={`group flex items-center gap-1 px-2 py-1 rounded-md text-sm transition-colors ${isActive ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"}`}
        style={{ paddingLeft: `${depth * 10 + 8}px` }}
      >
        {hasChildren ? (
          <button type="button" onClick={() => setExpanded(!expanded)} className="p-0.5 flex-shrink-0">
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : <span className="w-4 flex-shrink-0" />}
        <Link href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${page.id}`} className="flex items-center gap-1.5 flex-1 min-w-0 no-underline text-inherit">
          <span className="text-xs flex-shrink-0">{page.icon ?? "📄"}</span>
          <span className="truncate text-xs">{page.title || "Untitled"}</span>
        </Link>
      </div>
      {expanded && page.childPages?.map(child => (
        <SidebarPageNode key={child.id} page={child} workspaceSlug={workspaceSlug} depth={depth + 1} />
      ))}
    </div>
  );
}

// Routes that ship their own contextual sidebar (PageSidebar, SpaceSidebar).
// On these routes the platform sidebar starts collapsed by default so users
// don't see two stacked sidebars eating horizontal space — until the user
// explicitly toggles, after which their preference is respected.
const HAS_OWN_SIDEBAR_PATTERNS = [/\/pages(\/|$)/, /\/spaces\/[^/]+/];
// Space settings is the exception: it deliberately does not render the space
// sidebar, so collapsing the platform sidebar there would take away the main
// navigation without anything replacing it.
const NO_OWN_SIDEBAR_PATTERNS = [/\/spaces\/[^/]+\/settings(\/|$)/];
function pathHasOwnSidebar(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  if (NO_OWN_SIDEBAR_PATTERNS.some((re) => re.test(pathname))) return false;
  return HAS_OWN_SIDEBAR_PATTERNS.some((re) => re.test(pathname));
}

export function Sidebar() {
  const companySlug = useCompanySlug();
  // First mount picks an initial collapsed state from (a) user's saved
  // preference if they've ever toggled it manually, otherwise (b) whether
  // the current route has its own sidebar. SSR returns false to keep the
  // first paint stable; the effect on mount fixes it up before paint.
  // The user's own preference. Kept separate from the value the render uses so
  // a detail view can force a collapse without overwriting their choice.
  const [isCollapsedPref, setIsCollapsed] = useState(false);
  // A detail view (e.g. an open space entry) asks for the full page width.
  // OR-ed in below, never written back — closing the entry restores whatever
  // the user had set.
  const contentFocus = useLayoutStore((s) => s.contentFocus);
  const isCollapsed = contentFocus || isCollapsedPref;
  const [userToggled, setUserToggled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [projects, setProjects] = useState<ProjectWithLinks[]>([]);
  const [teams, setTeams] = useState<SidebarTeam[]>([]);
  const [teamsExpanded, setTeamsExpanded] = useState(true);
  const [workspaceSlug, setWorkspaceSlug] = useState("");
  const { data: myWorkspaces } = useWorkspaces();
  const [isSystemAdmin, setIsSystemAdmin] = useState(false);
  const [capabilities, setCapabilities] = useState<Record<string, unknown>>({});
  const [isPersonalWs, setIsPersonalWs] = useState(false);
  const [spaces, setSpaces] = useState<Array<{ id: string; name: string; slug: string; color: string | null; icon: string | null }>>([]);
  const [spacesExpanded, setSpacesExpanded] = useState(true);
  const [pages, setPages] = useState<Array<{ id: string; title: string; icon: string | null; status: string; childPages?: Array<{ id: string; title: string; icon: string | null; status: string; childPages?: unknown[] }> }>>([]);
  const [pagesExpanded, setPagesExpanded] = useState(true);
  const [workspaceId, setWorkspaceId] = useState("");
  const pathname = usePathname();


  const toggle = useCallback(() => {
    // User explicitly chose a state — pin their preference so route changes
    // stop overriding it.
    setIsCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem("sidebar:collapsed", String(next));
        localStorage.setItem("sidebar:userToggled", "1");
      } catch {
        // localStorage unavailable (SSR / privacy mode) — in-memory state still works.
      }
      return next;
    });
    setUserToggled(true);
  }, []);
  useKeyboardShortcut("meta+b", toggle);

  // Hydrate from localStorage + apply the route-aware default.
  useEffect(() => {
    let saved: string | null = null;
    let toggled: string | null = null;
    try {
      saved = localStorage.getItem("sidebar:collapsed");
      toggled = localStorage.getItem("sidebar:userToggled");
    } catch {
      // ignore
    }
    if (toggled === "1" && saved !== null) {
      setUserToggled(true);
      setIsCollapsed(saved === "true");
      return;
    }
    setIsCollapsed(pathHasOwnSidebar(pathname));
  // Run only on first mount; subsequent path changes handled by the effect below.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When the user navigates between routes, auto-collapse on routes that
  // have their own sidebar — but only if the user hasn't manually toggled.
  useEffect(() => {
    if (userToggled) return;
    setIsCollapsed(pathHasOwnSidebar(pathname));
  }, [pathname, userToggled]);

  // Detect mobile viewport
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(e.matches);
      if (!e.matches) setMobileOpen(false);
    };
    onChange(mql);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // Expose toggle function for TopBar hamburger
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__toggleMobileSidebar = () => setMobileOpen((o) => !o);
    return () => {
      delete (window as unknown as Record<string, unknown>).__toggleMobileSidebar;
    };
  }, []);

  // Auto-close sidebar on navigation (mobile)
  useEffect(() => {
    if (isMobile) setMobileOpen(false);
  }, [pathname, isMobile]);

  // Extract workspace slug from URL path. Skip top-level routes that
  // aren't workspaces (auth, onboarding, /companies, /profile, /tasks,
  // /my-buckets, /deleted-items) so the sidebar keeps the user's last
  // real workspace slug while they're on those pages — otherwise sidebar
  // links rebuild against the wrong prefix and 404.
  useEffect(() => {
    // Keep the last real workspace while the user is on an app-level route
    // (/companies, /profile, ...), so sidebar links don't rebuild against a
    // prefix that doesn't exist. parseRoute returns "" for those.
    // Opened or reloaded there, the workspace is the one last used.
    const { workspaceSlug: candidate } = parseRoute(pathname);
    if (candidate) setWorkspaceSlug(candidate);
    else setWorkspaceSlug((current) => current || (pickDefaultWorkspaceSlug(myWorkspaces) ?? ""));
  }, [pathname, myWorkspaces]);

  // Check if the current user is a system admin
  useEffect(() => {
    void (async () => {
      try {
        const me = await api.get<{ isSystemAdmin?: boolean }>("/users/me");
        setIsSystemAdmin(Boolean(me.isSystemAdmin));
      } catch {
        setIsSystemAdmin(false);
      }
    })();
  }, []);

  // Fetch projects for the workspace
  useEffect(() => {
    if (!workspaceSlug) return;
    // The lists below belong to ONE workspace. Empty them the moment the
    // workspace changes, and let only the newest load write: otherwise the
    // previous workspace's projects, spaces and pages stay on screen next to
    // the new workspace's content (for good, when the new one fails to load),
    // and a slow answer for the old workspace can land on top of the new one.
    let stale = false;
    setProjects([]);
    setTeams([]);
    setSpaces([]);
    setPages([]);
    setWorkspaceId("");
    setCapabilities({});
    setIsPersonalWs(false);
    void (async () => {
      try {
        // First get workspace ID from slug
        const workspaces = await api.get<{ id: string; slug: string }[]>("/workspaces");
        if (stale) return;
        const workspace = workspaces.find((w: Record<string, unknown>) => w.slug === workspaceSlug) as { id: string; slug: string; isPersonal?: boolean } | undefined;
        if (!workspace) return;
        setIsPersonalWs(Boolean(workspace.isPersonal));

        const projData = await api.get<ProjectWithLinks[]>(`/workspaces/${workspace.id}/projects`);
        if (stale) return;
        setProjects(projData);

        // Fetch teams
        const teamsData = await api.get<SidebarTeam[]>(`/workspaces/${workspace.id}/teams`);
        if (stale) return;
        setTeams(teamsData.slice(0, 5));

        setWorkspaceId(workspace.id);

        // Fetch spaces
        try {
          const spacesData = await api.get<Array<{ id: string; name: string; slug: string; color: string | null; icon: string | null }>>(`/workspaces/${workspace.id}/spaces`);
          if (stale) return;
          setSpaces(spacesData.slice(0, 10));
        } catch {}

        // Fetch pages
        try {
          const pagesData = await api.get<{ items: Array<{ id: string; title: string; icon: string | null; status: string; childPages?: unknown[] }> }>(`/workspaces/${workspace.id}/pages?parentPageId=null&includeChildren=1`);
          if (stale) return;
          setPages((pagesData.items ?? []).slice(0, 20) as typeof pages);
        } catch {}

        // Fetch capabilities
        try {
          const capsData = await api.get<{ capabilities: Record<string, unknown> }>(`/workspaces/${workspace.id}/my-capabilities`);
          if (stale) return;
          setCapabilities(capsData.capabilities ?? {});
        } catch {
          // default to showing all items
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      stale = true;
    };
  }, [workspaceSlug]);

  // On mobile, hide sidebar unless mobileOpen
  if (isMobile && !mobileOpen) {
    return null;
  }

  const sidebarContent = (
    <aside
      className={`flex flex-col border-r border-border bg-surface h-full overflow-hidden ${
        isMobile ? "w-[240px] min-w-[240px]" : ""
      }`}
      style={
        isMobile
          ? undefined
          : {
              width: isCollapsed ? 56 : 240,
              minWidth: isCollapsed ? 56 : 240,
              transition: "width 200ms ease-in-out, min-width 200ms ease-in-out",
            }
      }
    >
      {/* Workspace header */}
      <div className="p-3 border-b border-border">
        <div className={`flex items-center ${isCollapsed ? "flex-col gap-2" : "gap-2"}`}>
          <div className="flex-1 min-w-0">
            <WorkspaceSwitcher isCollapsed={isCollapsed} />
          </div>
          <button
            type="button"
            onClick={toggle}
            className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text shrink-0"
            title={isCollapsed ? "Expand sidebar (⌘B)" : "Collapse sidebar (⌘B)"}
            aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {isCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          </button>
        </div>
      </div>

      {/* Single unified navigation */}
      <nav className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {/* GTD quick add */}
        {!isCollapsed && (
          <div className="px-2 py-1">
            <GtdQuickAdd variant="button" />
          </div>
        )}

        {/* Main nav items */}
        {NAV_ITEMS.filter((item) => {
          if (!item.capability) return true;
          const val = capabilities[item.capability];
          if (val === undefined) return true;
          if (typeof val === "boolean") return val;
          return val !== "none";
        }).map((item) => (
          <Link
            key={item.label}
            href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/${item.href}` : "#"}
            className={`flex items-center gap-3 px-2 py-1.5 rounded-md text-sm transition-colors no-underline ${
              `${pathname ?? ""}/`.includes(`/${item.href}/`) ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
            }`}
          >
            <item.icon size={18} />
            {!isCollapsed && <span>{item.label}</span>}
          </Link>
        ))}

        {/* Spaces section */}
        {spaces.length > 0 && !isCollapsed && (
          <div className="mt-4 pt-3 border-t border-border">
            <div className="flex items-center justify-between px-2 mb-1">
              <button
                type="button"
                onClick={() => setSpacesExpanded(!spacesExpanded)}
                className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted hover:text-text"
              >
                {spacesExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                Spaces
              </button>
              <Link
                href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces` : "#"}
                className="p-0.5 text-text-muted hover:text-text rounded no-underline"
                title="View all spaces"
              >
                <Plus size={12} />
              </Link>
            </div>
            {spacesExpanded && spaces.map((space) => (
              <Link
                key={space.id}
                href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces/${space.id}` : "#"}
                className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-sm transition-colors no-underline ${
                  pathname?.includes(`/spaces/${space.id}`) ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                <div
                  className="w-2 h-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: space.color ?? "var(--color-accent)" }}
                />
                <span className="truncate">
                  {space.icon && <span className="mr-1">{space.icon}</span>}
                  {space.name}
                </span>
              </Link>
            ))}
          </div>
        )}
        {spaces.length === 0 && !isCollapsed && (
          <div className="mt-4 pt-3 border-t border-border">
            <Link
              href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/spaces` : "#"}
              className={`flex items-center gap-3 px-2 py-1.5 rounded-md text-sm transition-colors no-underline ${
                pathname?.includes("/spaces") ? "bg-accent/10 text-accent font-medium" : "text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              <Boxes size={18} />
              <span>Spaces</span>
            </Link>
          </div>
        )}

        {/* Pages section */}
        {!isCollapsed && (
          <div className="mt-4 pt-3 border-t border-border">
            <div className="flex items-center justify-between px-2 mb-1">
              <button
                type="button"
                onClick={() => setPagesExpanded(!pagesExpanded)}
                className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted hover:text-text"
              >
                {pagesExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                Pages
              </button>
              <div className="flex items-center gap-0.5">
                <Link href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/templates` : "#"} className="p-0.5 text-text-muted hover:text-text rounded no-underline" title="Templates">
                  <LayoutTemplate size={12} />
                </Link>
                <Link href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages` : "#"} className="p-0.5 text-text-muted hover:text-text rounded no-underline" title="All pages">
                  <Plus size={12} />
                </Link>
              </div>
            </div>
            {pagesExpanded && (
              <>
                {pages.length === 0 ? (
                  <div className="px-3 py-2 text-[11px] text-text-muted">No pages yet</div>
                ) : (
                  <div className="space-y-0.5">
                    {pages.map(page => (
                      <SidebarPageNode key={page.id} page={page as SidebarPage} workspaceSlug={workspaceSlug} depth={0} />
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1 px-2 mt-1">
                  <Link href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/wiki` : "#"} className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] text-text-muted hover:text-text hover:bg-surface-2 no-underline">
                    <BookOpen size={12} /> Wiki
                  </Link>
                  {!isFeatureHidden("guest_portals") && (
                    <Link href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/portals` : "#"} className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] text-text-muted hover:text-text hover:bg-surface-2 no-underline">
                      <UserCircle size={12} /> Portals
                    </Link>
                  )}
                  <Link href={workspaceSlug ? `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/hub` : "#"} className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] text-text-muted hover:text-text hover:bg-surface-2 no-underline">
                    <FileText size={12} /> Hub
                  </Link>
                </div>
              </>
            )}
          </div>
        )}
      </nav>

      {/* Footer: Help menu */}
      <div className="p-2 border-t border-border">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label="Help"
              title="Help"
              className={`w-full flex items-center gap-3 px-2 py-1.5 rounded-md text-sm text-text-muted hover:text-text hover:bg-surface-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                isCollapsed ? "justify-center" : ""
              }`}
            >
              <HelpCircle size={18} aria-hidden />
              {!isCollapsed && <span>Help</span>}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              side={isCollapsed ? "right" : "top"}
              align="start"
              sideOffset={6}
              className="w-60 rounded-lg border border-border bg-surface p-1 shadow-lg z-50"
            >
              <DropdownMenu.Label className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                Help
              </DropdownMenu.Label>
              {HELP_LINKS.filter((item) => item.kind === "doc").map((item) => (
                <DropdownMenu.Item key={item.id} asChild>
                  <Link
                    href={item.href}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-text hover:bg-surface-2 focus:bg-surface-2 cursor-pointer outline-none no-underline"
                  >
                    <BookOpen size={14} className="text-text-muted shrink-0" aria-hidden />
                    <span className="truncate">{item.title}</span>
                  </Link>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              {HELP_LINKS.filter((item) => item.kind === "contact").map((item) => (
                <DropdownMenu.Item key={item.id} asChild>
                  <Link
                    href={item.href}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-text hover:bg-surface-2 focus:bg-surface-2 cursor-pointer outline-none no-underline"
                  >
                    <Mail size={14} className="text-text-muted shrink-0" aria-hidden />
                    <span className="truncate">{item.title}</span>
                  </Link>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </aside>
  );

  // On mobile, wrap with fixed overlay + backdrop
  if (isMobile) {
    return (
      <div className="fixed inset-0 z-50 flex">
        {sidebarContent}
        <div
          className="flex-1 bg-black/50"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      </div>
    );
  }

  return sidebarContent;
}
