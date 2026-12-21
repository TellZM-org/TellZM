"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Plus, Check, User } from "lucide-react";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { useActiveCompany } from "../../hooks/useActiveCompany";
import { useMyCompanies } from "../../hooks/useCompanies";
import { parseRoute } from "../../lib/route-segments";

type WorkspaceSwitcherProps = {
  isCollapsed: boolean;
};

export function WorkspaceSwitcher({ isCollapsed }: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const { data: allWorkspaces = [] } = useWorkspaces();
  const { active: activeCompany } = useActiveCompany();
  const { data: companies = [] } = useMyCompanies();

  // The routed workspace, read the way the middleware reads the address.
  const { workspaceSlug: currentSlug } = parseRoute(pathname);
  const current = allWorkspaces.find((w) => w.slug === currentSlug);

  // Build /<companySlug>/<workspaceSlug> hrefs by resolving each workspace's
  // owning Company by id. Fallback: legacy single-slug URL (middleware
  // resolves it).
  function buildHref(ws: typeof allWorkspaces[number]): string {
    const co = companies.find((c) => c.id === ws.companyId);
    return co ? `/${co.slug}/${ws.slug}` : `/${ws.slug}`;
  }

  // List shown in the popover: only workspaces belonging to the active
  // Company. The currently-routed workspace is always included so users
  // never lose sight of where they are — even if it belongs to a different
  // Company than the one they have selected.
  const workspaces = activeCompany
    ? allWorkspaces.filter(
        (w) => w.companyId === activeCompany.id || w.slug === currentSlug,
      )
    : allWorkspaces;

  const isCurrentPersonal = Boolean(current?.isPersonal);
  const initial = (current?.name ?? "W").charAt(0).toUpperCase();
  const displayName = isCurrentPersonal ? "My Workspace" : (current?.name ?? "Workspace");

  const handleSwitch = (ws: typeof allWorkspaces[number]) => {
    setOpen(false);
    router.push(buildHref(ws));
  };

  const homeHref = current ? buildHref(current) : "#";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div className="flex items-center gap-1 w-full">
        <Link
          href={homeHref}
          className="flex items-center gap-2 flex-1 min-w-0 px-1 py-1 rounded-md hover:bg-surface-2 transition-colors text-left"
          title={`Go to ${displayName} home`}
        >
          {isCurrentPersonal ? (
            <div className="w-7 h-7 rounded-md bg-accent/20 flex items-center justify-center text-accent shrink-0">
              <User size={16} />
            </div>
          ) : (
            <div className="w-7 h-7 rounded-md bg-accent flex items-center justify-center text-white text-xs font-bold shrink-0">
              {initial}
            </div>
          )}
          {!isCollapsed && (
            <span className="text-sm font-medium text-text truncate flex-1">
              {displayName}
            </span>
          )}
        </Link>
        {!isCollapsed && (
          <Popover.Trigger asChild>
            <button
              type="button"
              className="p-1 rounded-md hover:bg-surface-2 text-text-muted shrink-0"
              aria-label="Switch workspace"
            >
              <ChevronDown size={14} />
            </button>
          </Popover.Trigger>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content
          className="w-64 bg-surface border border-border rounded-lg shadow-lg p-1 z-50"
          sideOffset={4}
          align="start"
        >
          <div className="px-2 py-1.5 text-xs font-medium text-text-muted">
            <div className="uppercase">Workspaces</div>
            {activeCompany && (
              <div className="mt-0.5 normal-case text-[10px] truncate">
                in <span className="text-text">{activeCompany.name}</span>
              </div>
            )}
          </div>
          {workspaces.map((ws) => {
            const isActive = ws.slug === currentSlug;
            const isPersonal = Boolean(ws.isPersonal);
            return (
              <button
                key={ws.id}
                onClick={() => handleSwitch(ws)}
                className={`flex items-center gap-2 w-full px-2 py-2 rounded-md text-sm transition-colors ${
                  isActive ? "bg-surface-2 text-text" : "text-text hover:bg-surface-2"
                }`}
              >
                {isPersonal ? (
                  <div className="w-6 h-6 rounded bg-accent/20 flex items-center justify-center text-accent shrink-0">
                    <User size={14} />
                  </div>
                ) : (
                  <div className="w-6 h-6 rounded bg-accent flex items-center justify-center text-white text-xs font-bold shrink-0">
                    {ws.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <span className="truncate flex-1 text-left">
                  {isPersonal ? "My Workspace" : ws.name}
                </span>
                {isActive && <Check size={14} className="text-accent shrink-0" />}
              </button>
            );
          })}
          {workspaces.length === 0 && (
            <div className="px-2 py-2 text-sm text-text-muted">No workspaces</div>
          )}
          <div className="border-t border-border mt-1 pt-1">
            <button
              onClick={() => {
                setOpen(false);
                // Carry the switcher's active company so the new workspace is
                // filed under it (not the user's oldest company membership).
                router.push(activeCompany ? `/onboarding?company=${encodeURIComponent(activeCompany.id)}` : "/onboarding");
              }}
              className="flex items-center gap-2 w-full px-2 py-2 rounded-md hover:bg-surface-2 text-sm text-text-muted"
            >
              <Plus size={16} />
              <span>Create workspace</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
