"use client";

import { useState, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Database, Plus, Loader2, CheckSquare, FolderKanban, RefreshCw, Share2 } from "lucide-react";
import { useIsGuest, useWorkspaces } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { useBaseTables, useCreateBaseTable } from "../../../../src/hooks/useBaseTables";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";

export default function DataHomePage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w: { slug: string }) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id as string | undefined;
  const isGuest = useIsGuest(workspaceId);
  const { isSuccess: isRightsKnown, hasCapability } = useMyCapabilities(workspaceId);

  const { data: tables, isLoading } = useBaseTables(workspaceId);
  const createTable = useCreateBaseTable(workspaceId ?? "");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const submit = async () => {
    const name = newName.trim();
    if (!name || !workspaceId) return;
    const table = await createTable.mutateAsync({ name });
    setNewName("");
    setCreating(false);
    router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${table.id}`);
  };

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold text-text flex items-center gap-2">
            <Database size={20} className="text-accent" /> Data
          </h1>
          <p className="text-sm text-text-muted mt-1">
            Custom tables you can shape into any workflow — CRM, leads, events, inventory.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!isGuest && (
            <>
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/apis`}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border text-text-muted hover:text-text hover:bg-surface-2 rounded-md no-underline transition-colors"
              >
                <Share2 size={14} /> Manage APIs
              </Link>
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md"
              >
                <Plus size={14} /> New table
              </button>
            </>
          )}
        </div>
      </div>

      {creating && (
        <div className="mb-4 flex items-center gap-2 p-3 border border-border rounded-lg bg-surface">
          <input
            type="text"
            value={newName}
            autoFocus
            placeholder="Table name (e.g. Leads)"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
              if (e.key === "Escape") {
                setCreating(false);
                setNewName("");
              }
            }}
            className="flex-1 bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!newName.trim() || createTable.isPending}
            className="px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => {
              setCreating(false);
              setNewName("");
            }}
            className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
          >
            Cancel
          </button>
        </div>
      )}

      {/* System data sources */}
      <div className="mb-6">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2">
          System data
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            {
              key: "gtd",
              icon: CheckSquare,
              title: "Get Things Done",
              blurb: "Personal task management -- capture, organize, and track everything.",
              isGtd: true,
            },
            {
              key: "tasks",
              icon: CheckSquare,
              title: "Tasks",
              blurb: "Build dashboards over every task you can access.",
            },
            {
              key: "projects",
              icon: FolderKanban,
              title: "Projects",
              blurb: "Cross-cutting view over every project in the workspace.",
            },
            {
              key: "routine_runs",
              icon: RefreshCw,
              title: "Routine runs",
              blurb: "Completion history for every routine in the workspace.",
            },
          ].filter((source) => source.key !== "routine_runs" || !isRightsKnown || hasCapability("view_routines")).map((source) => (
            <Link
              key={source.key}
              href={
                "isGtd" in source && source.isGtd
                  ? `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/gtd`
                  : `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/system/${
                      source.key === "routine_runs" ? "routine-runs" : source.key
                    }`
              }
              className="block border border-border rounded-xl p-4 bg-surface hover:bg-surface-2 no-underline transition-colors"
            >
              <div className="flex items-center gap-2">
                <source.icon size={14} className="text-accent" />
                <div className="text-sm font-semibold text-text">{source.title}</div>
                {"isGtd" in source && source.isGtd ? (
                  <span className="ml-auto text-[10px] text-accent italic">personal</span>
                ) : (
                  <span className="ml-auto text-[10px] text-text-muted italic">read-only</span>
                )}
              </div>
              <div className="text-xs text-text-muted mt-1.5">{source.blurb}</div>
            </Link>
          ))}
        </div>
      </div>

      <h2 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2">
        Custom tables
      </h2>
      {isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="animate-spin text-text-muted" />
        </div>
      ) : !tables || tables.length === 0 ? (
        <div className="border border-dashed border-border rounded-xl p-12 text-center">
          <Database size={32} className="mx-auto text-text-muted mb-3" />
          <p className="text-sm text-text-muted">
            {isGuest ? "Guests see no data tables." : <>No custom tables yet. Click <strong>New table</strong> to create your first one.</>}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          {tables.map((table) => (
            <Link
              key={table.id}
              href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${table.id}`}
              className="block border border-border rounded-xl p-4 bg-surface hover:bg-surface-2 no-underline transition-colors"
            >
              <div className="text-sm font-semibold text-text">{table.name}</div>
              <div className="text-xs text-text-muted mt-0.5">
                {table.recordCount} {table.recordCount === 1 ? "record" : "records"}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
