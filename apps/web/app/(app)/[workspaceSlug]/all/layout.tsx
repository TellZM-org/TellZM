"use client";

import { useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { usePathname, useParams } from "next/navigation";
import { Layers, List as ListIcon, Table as TableIcon } from "lucide-react";
import { WorkspaceTabBar } from "../../../../src/components/layout/WorkspaceTabBar";
import type { AllWorkPreference } from "@axon/shared-types";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useUserPreference, useSetUserPreference } from "../../../../src/hooks/useUserPreference";
import { useAllWorkStore } from "../../../../src/stores/all-work.store";
import { useInvalidateAllWork } from "../../../../src/hooks/useAllWork";
import { HierarchyToggleBar } from "../../../../src/components/all-work/HierarchyToggleBar";
import { AllWorkFilters } from "../../../../src/components/all-work/AllWorkFilters";
import { AllWorkSortMenu } from "../../../../src/components/all-work/AllWorkSortMenu";
import { useDebounce } from "../../../../src/hooks/useDebounce";

const TABS = [
  { slug: "list", label: "List", icon: ListIcon },
  { slug: "table", label: "Table", icon: TableIcon },
] as const;

export default function AllWorkLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ workspaceSlug: string }>();
  const pathname = usePathname();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const activeTab = pathname?.endsWith("/table") ? "table" : "list";
  const prefKey = workspaceId ? `all-work:${workspaceId}:${activeTab}` : undefined;

  const { data: savedPref } = useUserPreference<AllWorkPreference>(prefKey);
  const setPref = useSetUserPreference();
  const store = useAllWorkStore();
  const invalidate = useInvalidateAllWork(workspaceId);

  // Hydrate store from saved preference on first load
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (savedPref && !hydratedRef.current) {
      store.hydrateFromPreference(savedPref);
      hydratedRef.current = true;
    }
  }, [savedPref, store]);

  // Save preference on store change (debounced)
  const savePref = useCallback(
    (pref: AllWorkPreference) => {
      if (!prefKey) return;
      setPref.mutate({ key: prefKey, value: pref });
    },
    [prefKey, setPref],
  );
  const debouncedSavePref = useDebounce(savePref, 800);

  // Subscribe to store changes
  useEffect(() => {
    if (!hydratedRef.current) return;
    const unsub = useAllWorkStore.subscribe(() => {
      debouncedSavePref(useAllWorkStore.getState().toPreference());
    });
    return unsub;
  }, [debouncedSavePref]);

  // Listen for task mutations to refresh the tree
  useEffect(() => {
    const handler = () => invalidate();
    window.addEventListener("tellzm:task-mutated", handler);
    return () => window.removeEventListener("tellzm:task-mutated", handler);
  }, [invalidate]);

  return (
    <div className="flex flex-col h-full">
      <WorkspaceTabBar workspaceSlug={params!.workspaceSlug!} activeTab="all-work" />

      {/* Sub-header with view tabs + controls */}
      <div className="px-6 pt-4 pb-3 border-b border-border">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Layers size={20} className="text-accent" />
            <h1 className="text-xl font-semibold text-text">All Projects</h1>
          </div>
        </div>

        {/* Tab strip + controls */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Tabs */}
          <div className="flex items-center gap-0.5 bg-surface-2 rounded-lg p-0.5">
            {TABS.map((tab) => {
              const href = `/${params!.workspaceSlug}/all/${tab.slug}`;
              const isActive = activeTab === tab.slug;
              const Icon = tab.icon;
              return (
                <Link
                  key={tab.slug}
                  href={href}
                  className={`flex items-center gap-1.5 px-3 py-1 text-xs rounded-md transition-colors ${
                    isActive
                      ? "bg-surface text-text shadow-sm"
                      : "text-text-muted hover:text-text"
                  }`}
                >
                  <Icon size={13} />
                  {tab.label}
                </Link>
              );
            })}
          </div>

          <div className="h-4 w-px bg-border" />

          <HierarchyToggleBar />

          <div className="h-4 w-px bg-border" />

          <AllWorkSortMenu />
        </div>

        <div className="mt-2">
          <AllWorkFilters />
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
