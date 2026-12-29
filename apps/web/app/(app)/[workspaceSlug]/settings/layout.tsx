"use client";

import { use } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Settings,
  Users,
  UsersRound,
  Shield,
  ShieldCheck,
  Tag,
  RefreshCw,
  LayoutGrid,
  Globe,
  Upload,
  Bot,
  History,
  KeyRound,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { workspaceSettingsNavTail } from "@edition/nav";
import { EDITION_NAV_ICONS } from "../../../../src/lib/edition-nav-icons";
import { isFeatureHidden } from "../../../../src/lib/hidden-features";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";

// Tabs hidden in personal workspaces (no team features or billing)
const PERSONAL_HIDDEN_TABS = new Set(["members", "teams", "permissions", "roles", "roles/audit", "billing", "mcp-access"]);

type NavItem = { icon: LucideIcon; label: string; href: string };

const SETTINGS_NAV: NavItem[] = [
  { icon: Settings, label: "General", href: "general" },
  { icon: Users, label: "Members", href: "members" },
  { icon: UsersRound, label: "Teams", href: "teams" },
  { icon: Shield, label: "Permissions", href: "permissions" },
  { icon: ShieldCheck, label: "Roles", href: "roles" },
  { icon: History, label: "Audit Log", href: "roles/audit" },
  { icon: Tag, label: "Tags", href: "tags" },
  { icon: RefreshCw, label: "Recurring", href: "recurring" },
  { icon: LayoutGrid, label: "Board Defaults", href: "board-defaults" },
  { icon: Upload, label: "Uploads", href: "uploads" },
  { icon: Bot, label: "AI Assistants", href: "assistants" },
  { icon: KeyRound, label: "MCP Access", href: "mcp-access" },
  // 062 FR-012 — deliberately a top-level tab, not buried under a space. The
  // point is to see every live public form WITHOUT inspecting each space.
  { icon: Globe, label: "Public Forms", href: "public-forms" },
  { icon: Trash2, label: "Trash", href: "deleted" },
];

function editionNav(specs: typeof workspaceSettingsNavTail): NavItem[] {
  return specs.map((item) => ({
    label: item.label,
    href: item.href,
    icon: EDITION_NAV_ICONS[item.icon],
  }));
}

export default function SettingsLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ workspaceSlug: string }>;
  }
) {
  const params = use(props.params);

  const {
    children
  } = props;

  const companySlug = useCompanySlug();
  const pathname = usePathname();
  const basePath = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/settings`;
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const isPersonal = Boolean(workspace?.isPersonal);
  const { hasCapability } = useMyCapabilities(workspace?.id);

  const fullNav = [...SETTINGS_NAV, ...editionNav(workspaceSettingsNavTail)].filter(
    (item) => item.href !== "recurring" || !isFeatureHidden("recurring_tasks"),
  );
  const capabilityGated = fullNav.filter((item) => {
    if (item.href === "mcp-access" || item.href === "board-defaults") return hasCapability("access_settings");
    if (item.href === "permissions") return hasCapability("manage_members");
    if (item.href === "uploads") return hasCapability("manage_integrations");
    if (item.href === "deleted") return hasCapability("manage_deleted_items");
    if (item.href === "roles/audit") return hasCapability("view_audit_log");
    return true;
  });
  const visibleNav = isPersonal
    ? capabilityGated.filter((item) => !PERSONAL_HIDDEN_TABS.has(item.href))
    : capabilityGated;

  return (
    <div className="flex h-full">
      {/* Settings sidebar */}
      <nav className="w-52 min-w-[208px] border-r border-border bg-surface p-3 space-y-0.5 overflow-y-auto">
        <h2 className="px-2 py-1.5 text-xs font-medium text-text-muted uppercase tracking-wider mb-2">
          Settings
        </h2>
        {visibleNav.map((item) => {
          const href = `${basePath}/${item.href}`;
          const isActive = pathname.startsWith(href);
          return (
            <Link
              key={item.href}
              href={href}
              data-guide={`settings-${item.href}`}
              className={`flex items-center gap-2.5 px-2 py-1.5 rounded-md text-sm transition-colors no-underline ${
                isActive
                  ? "bg-accent/10 text-accent font-medium"
                  : "text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              <item.icon size={16} />
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* Settings content */}
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
