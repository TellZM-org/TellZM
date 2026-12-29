"use client";

import { useState, useEffect, useMemo, useRef, useCallback, Suspense, use } from "react";
import {
  addDays,
  differenceInDays,
  format,
  startOfWeek,
  eachDayOfInterval,
  isWeekend,
  isSameDay,
} from "date-fns";
import { ChevronLeft, ChevronRight, Loader2, ZoomIn, ZoomOut } from "lucide-react";
import { TaskDetailPanel } from "../../../../../../src/components/tasks/TaskDetailPanel";
import { flattenTaskTree } from "../../../../../../src/lib/task-hierarchy";
import { PRIORITY_FILL_TEXT } from "../../../../../../src/lib/priority-colors";
import { api, errorText } from "../../../../../../src/lib/api-client";
import { useToast } from "../../../../../../src/components/ui/Toast";
import { useTaskPanel } from "../../../../../../src/hooks/useTaskPanel";
import { useRights } from "../../../../../../src/components/access/ViewOnly";


type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  creatorId?: string;
  assigneeId: string | null;
  sectionId: string | null;
  parentTaskId?: string | null;
  sortOrder?: number;
  subtasks?: Task[];
};

type Section = {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
};

type TaskLink = {
  id: string;
  sourceTaskId: string;
  targetTaskId: string;
  linkType: "BLOCKS" | "BLOCKED_BY" | "DUPLICATES" | "RELATED" | "DEPENDS_ON";
};

type DragMode = "move" | "resize-start" | "resize-end";

type DragState = {
  taskId: string;
  mode: DragMode;
  startX: number;
  deltaDays: number;
  originalStart: Date;
  originalEnd: Date;
  /** As stored: a bar is also drawn for a task with one date only. */
  storedStart: string | null;
  storedDue: string | null;
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "var(--color-priority-urgent)",
  HIGH: "var(--color-priority-high)",
  MEDIUM: "var(--color-priority-medium)",
  LOW: "var(--color-priority-low)",
  NONE: "var(--color-priority-none)",
};

const DAY_WIDTHS = [24, 36, 56, 80];
const ROW_HEIGHT = 36;
const LANE_HEIGHT = 28;
const SECTION_HEADER_HEIGHT = 26;
/** The row of dates: two lines of text (weekday and day), so taller than a section title. */
const DAY_HEADER_HEIGHT = 40;

// ─── Date helpers ───────────────────────────────────────────────
function taskBounds(task: Task): { start: Date; end: Date } | null {
  const start = task.startDate ? new Date(task.startDate) : task.dueDate ? new Date(task.dueDate) : null;
  const end = task.dueDate ? new Date(task.dueDate) : start;
  if (!start || !end) return null;
  return { start, end };
}

function overlaps(a: { start: Date; end: Date }, b: { start: Date; end: Date }) {
  return a.start <= b.end && b.start <= a.end;
}

function assignLanes(tasks: Task[]): Task[][] {
  const sorted = [...tasks].sort((a, b) => {
    const ba = taskBounds(a);
    const bb = taskBounds(b);
    if (!ba || !bb) return 0;
    return ba.start.getTime() - bb.start.getTime();
  });
  const lanes: { tasks: Task[]; bounds: { start: Date; end: Date }[] }[] = [];
  for (const task of sorted) {
    const bounds = taskBounds(task);
    if (!bounds) continue;
    const lane = lanes.find((l) => l.bounds.every((b) => !overlaps(b, bounds)));
    if (lane) {
      lane.tasks.push(task);
      lane.bounds.push(bounds);
    } else {
      lanes.push({ tasks: [task], bounds: [bounds] });
    }
  }
  return lanes.map((l) => l.tasks);
}

export default function TimelinePage(props: { params: Promise<{ projectId: string }> }) {
  const params = use(props.params);
  const rights = useRights();
  const { toast } = useToast();
  const { openTask } = useTaskPanel();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [links, setLinks] = useState<TaskLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(2);
  const [viewStart, setViewStart] = useState(() => startOfWeek(new Date()));
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingDeltaRef = useRef<number>(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const dayWidth = DAY_WIDTHS[zoomLevel] ?? 56;
  const totalDays = zoomLevel <= 1 ? 90 : 42;
  const viewEnd = addDays(viewStart, totalDays);
  const days = eachDayOfInterval({ start: viewStart, end: viewEnd });

  // ─── Fetch tasks + sections ───────────────────────────────────
  useEffect(() => {
    void (async () => {
      try {
        const [tasksData, sectionsData] = await Promise.all([
          api.get<Task[]>(`/projects/${params.projectId}/tasks?includeSubtasks=true`),
          api.get<Section[]>(`/projects/${params.projectId}/sections`),
        ]);
        setTasks(tasksData ?? []);
        setSections(sectionsData ?? []);
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    })();
  }, [params.projectId]);

  // ─── Fetch links for all visible tasks ────────────────────────
  useEffect(() => {
    if (tasks.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const results = await Promise.all(
          tasks.map((t) =>
            api
              .get<{ outgoing: TaskLink[]; incoming: TaskLink[] }>(
                `/tasks/${t.id}/links`,
              )
              .catch(() => undefined),
          ),
        );
        if (cancelled) return;
        const all: TaskLink[] = [];
        const seen = new Set<string>();
        for (const r of results) {
          if (!r) continue;
          for (const l of r.outgoing ?? []) {
            if (!seen.has(l.id)) {
              seen.add(l.id);
              all.push(l);
            }
          }
          for (const l of r.incoming ?? []) {
            if (!seen.has(l.id)) {
              seen.add(l.id);
              all.push(l);
            }
          }
        }
        setLinks(all);
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tasks]);

  // ─── Sectioned + hierarchical layout (one row per task) ──────
  const layout = useMemo(() => {
    type SectionRow = { task: Task; depth: number; code: string };
    type SectionLayout = {
      sectionId: string;
      name: string;
      rows: SectionRow[];
      y: number;
      height: number;
    };
    const sectionLayouts: SectionLayout[] = [];
    let y = 0;

    const buildSection = (id: string, name: string, sectionTasks: Task[]) => {
      if (sectionTasks.length === 0) return;
      const tree = flattenTaskTree(sectionTasks);
      const rows: SectionRow[] = tree.map((n) => ({ task: n.task, depth: n.depth, code: n.code }));
      const height = SECTION_HEADER_HEIGHT + rows.length * LANE_HEIGHT + 4;
      sectionLayouts.push({ sectionId: id, name, rows, y, height });
      y += height;
    };

    for (const section of sections) {
      const sectionTasks = tasks.filter((t) => t.sectionId === section.id);
      buildSection(section.id, section.name, sectionTasks);
    }
    const unsectioned = tasks.filter((t) => !t.sectionId);
    buildSection("__none__", "No Section", unsectioned);

    // Build task -> position map for arrows and rendering
    const taskPos = new Map<
      string,
      { x: number; y: number; width: number; sectionId: string; hasBar: boolean }
    >();
    for (const sl of sectionLayouts) {
      sl.rows.forEach((row, rowIdx) => {
        const bounds = taskBounds(row.task);
        const rowY = sl.y + SECTION_HEADER_HEIGHT + rowIdx * LANE_HEIGHT + 4;
        if (!bounds) {
          taskPos.set(row.task.id, {
            x: 0,
            y: rowY,
            width: 0,
            sectionId: sl.sectionId,
            hasBar: false,
          });
          return;
        }
        const offsetDays = differenceInDays(bounds.start, viewStart);
        const durationDays = Math.max(1, differenceInDays(bounds.end, bounds.start) + 1);
        taskPos.set(row.task.id, {
          x: offsetDays * dayWidth,
          y: rowY,
          width: durationDays * dayWidth - 4,
          sectionId: sl.sectionId,
          hasBar: true,
        });
      });
    }

    const totalHeight = y;
    return { sectionLayouts, taskPos, totalHeight };
  }, [tasks, sections, viewStart, dayWidth]);

  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);

  // ─── Drag handling (mouse events, rAF throttled) ──────────────
  const flushDrag = useCallback(() => {
    rafRef.current = null;
    const current = dragRef.current;
    if (!current) return;
    setDrag({ ...current, deltaDays: pendingDeltaRef.current });
  }, []);

  const onMouseDownBar = useCallback(
    (e: React.MouseEvent, task: Task, mode: DragMode) => {
      e.preventDefault();
      e.stopPropagation();
      const bounds = taskBounds(task);
      if (!bounds) return;
      const state: DragState = {
        taskId: task.id,
        mode,
        startX: e.clientX,
        deltaDays: 0,
        originalStart: bounds.start,
        originalEnd: bounds.end,
        storedStart: task.startDate,
        storedDue: task.dueDate,
      };
      dragRef.current = state;
      pendingDeltaRef.current = 0;
      setDrag(state);
    },
    [],
  );

  useEffect(() => {
    if (!drag) return;

    const onMove = (e: MouseEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const deltaPx = e.clientX - current.startX;
      const deltaDays = Math.round(deltaPx / dayWidth);
      if (deltaDays === pendingDeltaRef.current) return;
      pendingDeltaRef.current = deltaDays;
      if (rafRef.current == null) {
        rafRef.current = requestAnimationFrame(flushDrag);
      }
    };

    const onUp = async () => {
      const current = dragRef.current;
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (!current) {
        setDrag(null);
        return;
      }
      const deltaDays = pendingDeltaRef.current;
      dragRef.current = null;
      setDrag(null);

      if (deltaDays === 0) return;

      let newStart = current.originalStart;
      let newEnd = current.originalEnd;
      if (current.mode === "move") {
        newStart = addDays(current.originalStart, deltaDays);
        newEnd = addDays(current.originalEnd, deltaDays);
      } else if (current.mode === "resize-start") {
        newStart = addDays(current.originalStart, deltaDays);
        if (newStart > current.originalEnd) newStart = current.originalEnd;
      } else if (current.mode === "resize-end") {
        newEnd = addDays(current.originalEnd, deltaDays);
        if (newEnd < current.originalStart) newEnd = current.originalStart;
      }

      // Optimistic update
      setTasks((prev) =>
        prev.map((t) =>
          t.id === current.taskId
            ? {
                ...t,
                startDate: newStart.toISOString(),
                dueDate: newEnd.toISOString(),
              }
            : t,
        ),
      );

      try {
        await api.patch(`/tasks/${current.taskId}`, {
          startDate: newStart.toISOString(),
          dueDate: newEnd.toISOString(),
        });
      } catch (err) {
        toast("error", errorText(err, "The dates could not be saved."));
        setTasks((prev) =>
          prev.map((t) =>
            t.id === current.taskId
              ? {
                  ...t,
                  startDate: current.storedStart,
                  dueDate: current.storedDue,
                }
              : t,
          ),
        );
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [drag, dayWidth, flushDrag, toast]);

  const navigateWeek = (direction: number) => {
    setViewStart((prev) => addDays(prev, direction * 7));
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const gridWidth = days.length * dayWidth;

  // Preview positions for the currently-dragged task
  const previewFor = (taskId: string): { left: number; width: number } | null => {
    if (!drag || drag.taskId !== taskId) return null;
    const pos = layout.taskPos.get(taskId);
    if (!pos) return null;
    if (drag.mode === "move") {
      return { left: pos.x + drag.deltaDays * dayWidth, width: pos.width };
    }
    if (drag.mode === "resize-start") {
      const shift = drag.deltaDays * dayWidth;
      return { left: pos.x + shift, width: Math.max(dayWidth - 4, pos.width - shift) };
    }
    if (drag.mode === "resize-end") {
      const shift = drag.deltaDays * dayWidth;
      return { left: pos.x, width: Math.max(dayWidth - 4, pos.width + shift) };
    }
    return null;
  };

  // ─── Dependency arrow rendering ───────────────────────────────
  const arrows: { id: string; path: string; violation: boolean }[] = [];
  for (const link of links) {
    if (link.linkType !== "BLOCKED_BY" && link.linkType !== "DEPENDS_ON" && link.linkType !== "BLOCKS") continue;
    // BLOCKS: source blocks target → arrow source-end → target-start
    // BLOCKED_BY: source blocked_by target → arrow target-end → source-start
    // DEPENDS_ON: source depends on target → arrow target-end → source-start
    let fromId: string;
    let toId: string;
    if (link.linkType === "BLOCKS") {
      fromId = link.sourceTaskId;
      toId = link.targetTaskId;
    } else {
      fromId = link.targetTaskId;
      toId = link.sourceTaskId;
    }
    const from = layout.taskPos.get(fromId);
    const to = layout.taskPos.get(toId);
    if (!from || !to) continue;

    const x1 = from.x + from.width;
    const y1 = from.y + LANE_HEIGHT / 2 - 4;
    const x2 = to.x;
    const y2 = to.y + LANE_HEIGHT / 2 - 4;
    const violation = x1 > x2 + 2;
    const dx = Math.max(20, Math.abs(x2 - x1) / 2);
    const c1x = x1 + dx;
    const c2x = x2 - dx;
    const path = `M ${x1} ${y1} C ${c1x} ${y1} ${c2x} ${y2} ${x2} ${y2}`;
    arrows.push({ id: link.id, path, violation });
  }

  const todayOffset = differenceInDays(new Date(), viewStart);
  const todayVisible = todayOffset >= 0 && todayOffset <= totalDays;

  return (
    <>
      <div className="flex flex-col h-full">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-border flex-shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigateWeek(-1)}
              className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="text-sm font-medium text-text min-w-[200px] text-center">
              {format(viewStart, "MMM d")} &ndash; {format(viewEnd, "MMM d, yyyy")}
            </span>
            <button
              type="button"
              onClick={() => navigateWeek(1)}
              className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            >
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              onClick={() => setViewStart(startOfWeek(new Date()))}
              className="ml-2 px-2 py-1 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
            >
              Today
            </button>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.max(0, z - 1))}
              disabled={zoomLevel === 0}
              className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors disabled:opacity-30"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              onClick={() => setZoomLevel((z) => Math.min(DAY_WIDTHS.length - 1, z + 1))}
              disabled={zoomLevel === DAY_WIDTHS.length - 1}
              className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors disabled:opacity-30"
            >
              <ZoomIn size={14} />
            </button>
          </div>
        </div>

        <div className="flex flex-1 overflow-hidden">
          {/* Task list (left) */}
          <div className="w-[240px] min-w-[240px] border-r border-border overflow-y-auto flex-shrink-0">
            <div style={{ height: DAY_HEADER_HEIGHT }} aria-hidden className="sticky top-0 bg-surface border-b border-border" />
            {layout.sectionLayouts.map((sl) => (
              <div key={sl.sectionId} style={{ height: sl.height }}>
                <div
                  className="px-3 py-1.5 text-xs font-medium text-text-muted bg-surface-2 border-b border-border"
                  style={{ height: SECTION_HEADER_HEIGHT }}
                >
                  {sl.name}
                </div>
                <div className="relative" style={{ height: sl.height - SECTION_HEADER_HEIGHT }}>
                  {sl.rows.map((row, rowIdx) => (
                    <div
                      key={row.task.id}
                      className="absolute left-0 right-0 pr-3 text-[11px] text-text truncate hover:bg-surface-2 cursor-pointer flex items-center"
                      style={{
                        top: rowIdx * LANE_HEIGHT + 4,
                        height: LANE_HEIGHT - 4,
                        paddingLeft: 8 + row.depth * 16,
                      }}
                      title={row.task.title}
                    >
                      <span className="font-mono text-[10px] text-text-muted tabular-nums shrink-0 w-12">
                        {row.code}
                      </span>
                      <span className="truncate">{row.task.title}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Timeline grid (right) */}
          <div ref={scrollRef} className="flex-1 overflow-auto relative">
            <div
              ref={gridRef}
              className="relative"
              style={{ width: gridWidth, minHeight: "100%" }}
            >
              {/* Day headers */}
              <div
                className="flex border-b border-border sticky top-0 bg-surface z-20"
                style={{ height: DAY_HEADER_HEIGHT }}
              >
                {days.map((day) => {
                  const isToday = isSameDay(day, new Date());
                  return (
                    <div
                      key={day.toISOString()}
                      className={`flex-shrink-0 px-1 py-1 text-center border-r border-border ${
                        isWeekend(day) ? "bg-surface-2/50" : ""
                      } ${isToday ? "bg-accent/10" : ""}`}
                      style={{ width: dayWidth }}
                    >
                      <div className="text-[9px] text-text-muted uppercase">{format(day, "EEE")}</div>
                      <div className={`text-[11px] ${isToday ? "text-accent font-bold" : "text-text-muted"}`}>
                        {format(day, "d")}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Body — absolute positioned task bars over a weekend/today grid */}
              <div className="relative" style={{ height: layout.totalHeight }}>
                {/* Background day columns */}
                <div className="absolute inset-0 flex pointer-events-none">
                  {days.map((day) => (
                    <div
                      key={day.toISOString()}
                      className={`flex-shrink-0 border-r border-border/30 ${
                        isWeekend(day) ? "bg-surface-2/30" : ""
                      } ${isSameDay(day, new Date()) ? "bg-accent/5" : ""}`}
                      style={{ width: dayWidth }}
                    />
                  ))}
                </div>

                {/* Section dividers */}
                {layout.sectionLayouts.map((sl) => (
                  <div
                    key={sl.sectionId}
                    className="absolute left-0 right-0 pointer-events-none"
                    style={{ top: sl.y, height: sl.height }}
                  >
                    <div
                      className="absolute left-0 right-0 border-b border-border bg-surface-2/30"
                      style={{ top: 0, height: SECTION_HEADER_HEIGHT }}
                    />
                    <div
                      className="absolute left-0 right-0 border-b border-border"
                      style={{ top: sl.height - 1, height: 1 }}
                    />
                  </div>
                ))}

                {/* Dependency arrows */}
                <svg
                  className="absolute inset-0 pointer-events-none"
                  width={gridWidth}
                  height={layout.totalHeight}
                  style={{ overflow: "visible" }}
                >
                  <defs>
                    <marker
                      id="arrow-muted"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-text-muted)" opacity="0.6" />
                    </marker>
                    <marker
                      id="arrow-danger"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-danger)" />
                    </marker>
                  </defs>
                  {arrows.map((a) => (
                    <path
                      key={a.id}
                      d={a.path}
                      fill="none"
                      stroke={a.violation ? "var(--color-danger)" : "var(--color-text-muted)"}
                      strokeWidth={a.violation ? 2 : 1.5}
                      strokeOpacity={a.violation ? 0.9 : 0.55}
                      strokeDasharray={a.violation ? "4 3" : undefined}
                      markerEnd={a.violation ? "url(#arrow-danger)" : "url(#arrow-muted)"}
                    />
                  ))}
                </svg>

                {/* Task bars */}
                {layout.sectionLayouts.flatMap((sl) =>
                  sl.rows.map((row) => {
                    const task = row.task;
                    const pos = layout.taskPos.get(task.id);
                    if (!pos || !pos.hasBar) return null;
                    const preview = previewFor(task.id);
                    const mayEdit = rights.mayEditTask(task, tasksById);
                      const left = preview ? preview.left : pos.x;
                      const width = Math.max(dayWidth - 4, preview ? preview.width : pos.width);
                      const isDragging = drag?.taskId === task.id;
                      const color = PRIORITY_COLORS[task.priority] ?? "var(--color-accent)";
                      return (
                        <div
                          key={task.id}
                          className={`absolute rounded-md flex items-center text-[10px] ${PRIORITY_FILL_TEXT[task.priority] ?? "text-bg"} font-medium select-none transition-shadow ${
                            isDragging ? "shadow-lg ring-1 ring-white/20 z-10" : "hover:brightness-110"
                          }`}
                          style={{
                            left: left + 2,
                            top: pos.y,
                            width,
                            height: LANE_HEIGHT - 8,
                            backgroundColor: color,
                            cursor: !mayEdit.allowed ? "pointer" : isDragging ? "grabbing" : "grab",
                          }}
                          title={`${task.title}${task.startDate ? ` | ${format(new Date(task.startDate), "MMM d")}` : ""}${task.dueDate ? ` → ${format(new Date(task.dueDate), "MMM d")}` : ""}${mayEdit.reason ? ` | ${mayEdit.reason}` : ""}`}
                          onMouseDown={mayEdit.allowed ? (e) => onMouseDownBar(e, task, "move") : undefined}
                          {...(mayEdit.allowed
                            ? {}
                            : {
                                role: "button",
                                tabIndex: 0,
                                onClick: () => openTask(task.id),
                                onKeyDown: (e: React.KeyboardEvent) => {
                                  if (e.key === "Enter") openTask(task.id);
                                },
                              })}
                        >
                          {/* Left resize handle */}
                          {mayEdit.allowed && (
                            <div
                              className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/30 rounded-l-md"
                              onMouseDown={(e) => onMouseDownBar(e, task, "resize-start")}
                            />
                          )}
                          <div className="flex-1 px-2 truncate pointer-events-none">
                            {width > 60 ? task.title : ""}
                          </div>
                          {/* Right resize handle */}
                          {mayEdit.allowed && (
                            <div
                              className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/30 rounded-r-md"
                              onMouseDown={(e) => onMouseDownBar(e, task, "resize-end")}
                            />
                          )}
                        </div>
                      );
                    }),
                  )}

                {/* Today line */}
                {todayVisible && (
                  <div
                    className="absolute top-0 bottom-0 w-px bg-accent pointer-events-none z-10"
                    style={{ left: todayOffset * dayWidth + dayWidth / 2 }}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <Suspense>
        <TaskDetailPanel />
      </Suspense>
    </>
  );
}
