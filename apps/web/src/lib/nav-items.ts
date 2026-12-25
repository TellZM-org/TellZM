import {
  AppWindow, BarChart3, Calendar, ClipboardList, Database, FlaskConical, Folder, GitBranch, Inbox, ListChecks, Pen,
  RefreshCw, Workflow, Zap, type LucideIcon,
} from "lucide-react";

/** Who is offered something: a right of the role, and whether guests are left out. */
export type ShownTo = {
  capability?: string;
  /** Closed to guests, whatever their role says. */
  notForGuests?: true;
};

export type NavItem = ShownTo & { icon: LucideIcon; label: string; href: string };

/** The modules in the sidebar. A new one needs a step in the guide (`components/guide/chapters.ts`; a test checks it). */
export const NAV_ITEMS: NavItem[] = [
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
  { icon: Database, label: "Data", href: "data", notForGuests: true },
  { icon: FlaskConical, label: "Formulas", href: "formulas", capability: "view_formulas" },
  { icon: BarChart3, label: "Reports", href: "reports", capability: "view_reports" },
  // The library: authors manage processes there, everybody else finds the ones to start.
  { icon: Workflow, label: "Processes", href: "processes/library", capability: "view_processes" },
  { icon: Zap, label: "Workflows", href: "workflows", capability: "manage_workflows" },
];

/** A right that is not known yet does not hide anything: the server refuses what is closed in any case. */
export function isShownTo(item: ShownTo, person: { capabilities: Record<string, unknown>; isGuest: boolean }): boolean {
  if (item.notForGuests && person.isGuest) return false;
  if (!item.capability) return true;
  const right = person.capabilities[item.capability];
  return typeof right === "boolean" ? right : right !== "none";
}
