"use client";

import { useState, use } from "react";
import { useRouter } from "next/navigation";
import { useWorkspaces, useMe } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities, useReach } from "../../../../src/hooks/useCapabilities";
import { useRoutines, useCreateRoutine, useDeleteRoutine } from "../../../../src/hooks/useRoutines";
import { Plus, Loader2, RefreshCw, MoreHorizontal, Trash2, Calendar, Users, CheckSquare } from "lucide-react";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { useRoutineFilters, unknownFilterValues } from "../../../../src/hooks/useRoutineFilters";
import { RoutineFilterBar } from "../../../../src/components/routines/RoutineFilterBar";
import { RoutineQuickFilters } from "../../../../src/components/routines/RoutineQuickFilters";
import { applyRoutineFilters } from "../../../../src/components/routines/applyRoutineFilters";
import { isFilterActive } from "../../../../src/components/routines/routineFilterState";
import { withAccess } from "../../../../src/components/access/withAccess";

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "#F87171",
  HIGH: "#FB923C",
  MEDIUM: "#FBBF24",
  LOW: "#60A5FA",
  NONE: "#888884",
};

const FREQUENCY_LABELS: Record<string, string> = {
  MINUTELY: "Every N minutes",
  HOURLY: "Hourly",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  BIWEEKLY: "Bi-weekly",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  YEARLY: "Yearly",
};

function RoutinesPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const { data: routines, isLoading } = useRoutines(workspaceId);
  const mayCreate = useMyCapabilities(workspaceId || undefined).hasCapability("create_routines");
  const refusalFor = useReach(workspaceId || undefined, "manage_routines", "routines");
  const createMutation = useCreateRoutine(workspaceId);
  const deleteMutation = useDeleteRoutine(workspaceId);
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [filters, setFilters] = useRoutineFilters();
  const { data: currentUser } = useMe();

  const all = routines ?? [];
  // Date-relative filters resolve against the WORKSPACE day, so every member
  // sees the same boundaries and a shared link means the same thing for all of
  // them. Falls back to UTC only until an admin sets it.
  const timeZone = workspace?.timezone ?? "UTC";
  const { items: visibleRoutines, total: matchCount } = applyRoutineFilters(all, filters, {
    timeZone,
    currentUserId: currentUser?.id,
  });
  const knownParticipantIds = [
    ...new Set(all.flatMap((r) => r.participants.map((p) => p.userId))),
  ];
  const unknownValues = unknownFilterValues(filters, { participantIds: knownParticipantIds });
  const filtersActive = isFilterActive(filters);

  const handleCreate = () => {
    createMutation.mutate(
      {
        name: "New Routine",
        frequency: "DAILY",
        startDate: new Date().toISOString(),
        interval: 1,
        priority: "NONE",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      {
        onSuccess: (result) => {
          const newId = "id" in result ? (result as { id: string }).id : undefined;
          if (newId) router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/routines/${newId}`);
        },
      },
    );
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <RefreshCw size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Routines</h1>
          {routines && (
            <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
              {routines.length}
            </span>
          )}
        </div>
        {mayCreate && (
        <button
          onClick={handleCreate}
          disabled={createMutation.isPending}
          className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
        >
          {createMutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
          New Routine
        </button>
        )}
      </div>
      {createMutation.isError && (
        <p role="alert" className="px-6 pt-3 text-sm text-danger">
          The routine was not made: {(createMutation.error as Error).message}
        </p>
      )}

      <div className="flex-1 overflow-y-auto p-6">
        {all.length > 0 && (
          <div className="flex flex-col gap-2 mb-3">
            <RoutineQuickFilters
              state={filters}
              onChange={setFilters}
              currentUserId={currentUser?.id}
            />
            <RoutineFilterBar
              state={filters}
              onChange={setFilters}
              routines={all}
              unknownValues={unknownValues}
            />
            <span className="text-xs text-text-muted tabular-nums px-6">
              {matchCount} {matchCount === 1 ? "routine" : "routines"}
            </span>
          </div>
        )}

        {all.length > 0 && visibleRoutines.length === 0 ? (
          /* A filtered empty list must not look like an empty workspace — the
             two need different words and different remedies (FR-012). */
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <RefreshCw size={48} className="text-text-muted/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">No routines match these filters</h2>
            <p className="text-sm text-text-muted mb-4">
              Nothing in this workspace matches what you have selected.
            </p>
            <button
              onClick={() => setFilters({ search: "", status: [], frequency: [], priority: [], participants: [], runOutcome: [], due: "" })}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
            >
              Clear filters
            </button>
          </div>
        ) : !routines || routines.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <RefreshCw size={48} className="text-text-muted/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">No routines yet</h2>
            {mayCreate && (
              <>
                <p className="text-sm text-text-muted mb-4">
                  Create a routine to define recurring groups of tasks for your team.
                </p>
                <button
                  onClick={handleCreate}
                  className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
                >
                  <Plus size={14} />
                  Create your first routine
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="grid gap-3">
            {visibleRoutines.map((routine) => (
              <div
                key={routine.id}
                onClick={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/routines/${routine.id}`)}
                className="flex items-center gap-4 p-4 bg-surface border border-border rounded-lg hover:border-accent/30 cursor-pointer transition-colors group"
              >
                {/* Color + Active indicator */}
                <div className="relative">
                  <div
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: routine.color ?? "var(--color-accent)" }}
                  />
                  {!routine.isActive && (
                    <div className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-text-muted" />
                  )}
                </div>

                {/* Name + Frequency */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-text truncate">{routine.name}</span>
                    {!routine.isActive && (
                      <span className="text-[10px] px-1.5 py-0.5 bg-surface-2 text-text-muted rounded">Paused</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-text-muted">
                    <span className="flex items-center gap-1">
                      <Calendar size={11} />
                      {FREQUENCY_LABELS[routine.frequency] ?? routine.frequency}
                      {routine.interval > 1 && ` (every ${routine.interval})`}
                    </span>
                    <span className="flex items-center gap-1">
                      <CheckSquare size={11} />
                      {routine.taskCount} step{routine.taskCount === 1 ? "" : "s"}
                    </span>
                    <span className="flex items-center gap-1">
                      <Users size={11} />
                      {routine.participantCount}
                    </span>
                  </div>
                </div>

                {/* Priority */}
                <div
                  className="w-2 h-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: PRIORITY_COLORS[routine.priority] ?? "#888884" }}
                  title={routine.priority}
                />

                {/* Last run status */}
                {routine.lastRun && (
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                      routine.lastRun.status === "COMPLETED"
                        ? "bg-success/10 text-success"
                        : routine.lastRun.status === "IN_PROGRESS"
                          ? "bg-accent/10 text-accent"
                          : routine.lastRun.status === "SKIPPED"
                            ? "bg-warning/10 text-warning"
                            : "bg-surface-2 text-text-muted"
                    }`}
                  >
                    {routine.lastRun.status === "IN_PROGRESS" ? "In Progress" : routine.lastRun.status.toLowerCase()}
                  </span>
                )}

                {/* Menu */}
                {refusalFor(routine.creatorId) === undefined && <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => setMenuOpen(menuOpen === routine.id ? null : routine.id)}
                    aria-label={`Actions for ${routine.name}`}
                    className="p-1 rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-text-muted hover:text-text hover:bg-surface-2 transition-all"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {menuOpen === routine.id && (
                    <div className="absolute right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-xl z-10 py-1 min-w-[140px]">
                      <button
                        onClick={() => {
                          deleteMutation.mutate(routine.id);
                          setMenuOpen(null);
                        }}
                        className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-danger hover:bg-danger/10 transition-colors"
                      >
                        <Trash2 size={12} />
                        Delete
                      </button>
                    </div>
                  )}
                </div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default withAccess({ capability: "view_routines" }, RoutinesPage);
