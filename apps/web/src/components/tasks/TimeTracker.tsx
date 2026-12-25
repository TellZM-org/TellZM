"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Play, Square, Plus, Trash2, Clock } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import { useViewOnly } from "../access/ViewOnly";

type TimeEntry = {
  id: string;
  taskId: string;
  userId: string;
  duration: number; // minutes
  description: string | null;
  createdAt: string;
  user?: { id: string; name: string | null };
};

type TimerState = {
  isRunning: boolean;
  startTime: number; // ms timestamp
};

type TimeTrackerProps = {
  taskId: string;
};

function getTimerKey(taskId: string) {
  return `timer_${taskId}`;
}

function loadTimerState(taskId: string): TimerState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(getTimerKey(taskId));
    if (!raw) return null;
    return JSON.parse(raw) as TimerState;
  } catch {
    return null;
  }
}

function saveTimerState(taskId: string, state: TimerState | null) {
  if (typeof window === "undefined") return;
  if (!state) {
    localStorage.removeItem(getTimerKey(taskId));
  } else {
    localStorage.setItem(getTimerKey(taskId), JSON.stringify(state));
  }
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function TimeTracker({ taskId }: TimeTrackerProps) {
  const queryClient = useQueryClient();
  const isViewOnly = useViewOnly();
  const [timerState, setTimerState] = useState<TimerState | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [showManual, setShowManual] = useState(false);
  const [manualHours, setManualHours] = useState("");
  const [manualMinutes, setManualMinutes] = useState("");
  const [manualDescription, setManualDescription] = useState("");
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Load timer from localStorage on mount
  useEffect(() => {
    const saved = loadTimerState(taskId);
    if (saved?.isRunning) {
      setTimerState(saved);
    }
  }, [taskId]);

  // Tick interval when timer is running
  useEffect(() => {
    if (timerState?.isRunning) {
      const tick = () => {
        setElapsed(Date.now() - timerState.startTime);
      };
      tick();
      intervalRef.current = setInterval(tick, 1000);
      return () => {
        if (intervalRef.current) clearInterval(intervalRef.current);
      };
      return () => {
        if (intervalRef.current) clearInterval(intervalRef.current);
      };
    } else {
      setElapsed(0);
      if (intervalRef.current) clearInterval(intervalRef.current);
      return undefined;
    }
  }, [timerState]);

  const { data: entriesData } = useQuery<{
    totalMinutes: number;
    entries: TimeEntry[];
    byUser: Array<{ userId: string; name: string | null; totalMinutes: number }>;
  }>({
    queryKey: ["timeEntries", taskId],
    queryFn: () =>
      api.get<{
        totalMinutes: number;
        entries: TimeEntry[];
        byUser: Array<{ userId: string; name: string | null; totalMinutes: number }>;
      }>(`/tasks/${taskId}/time-entries`),
  });
  const entries = useMemo(() => entriesData?.entries ?? [], [entriesData]);

  const createEntry = useMutation({
    mutationFn: (body: { duration: number; description?: string }) =>
      api.post(`/tasks/${taskId}/time-entries`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["timeEntries", taskId] });
    },
  });

  const deleteEntry = useMutation({
    mutationFn: (entryId: string) =>
      api.delete(`/tasks/${taskId}/time-entries/${entryId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["timeEntries", taskId] });
    },
  });

  const startTimer = useCallback(() => {
    const state: TimerState = { isRunning: true, startTime: Date.now() };
    setTimerState(state);
    saveTimerState(taskId, state);
  }, [taskId]);

  const stopTimer = useCallback(() => {
    if (!timerState) return;
    const durationMs = Date.now() - timerState.startTime;
    const durationMinutes = Math.max(1, Math.round(durationMs / 60000));
    createEntry.mutate({ duration: durationMinutes });
    setTimerState(null);
    saveTimerState(taskId, null);
  }, [taskId, timerState, createEntry]);

  const handleManualAdd = () => {
    const h = parseInt(manualHours || "0", 10);
    const m = parseInt(manualMinutes || "0", 10);
    const total = h * 60 + m;
    if (total <= 0) return;
    createEntry.mutate({
      duration: total,
      description: manualDescription.trim() || undefined,
    });
    setManualHours("");
    setManualMinutes("");
    setManualDescription("");
    setShowManual(false);
  };

  // Compute totals
  const totalMinutes = entries.reduce((sum, e) => sum + e.duration, 0);
  const userBreakdown = new Map<string, { name: string; total: number }>();
  for (const entry of entries) {
    const userId = entry.userId;
    const existing = userBreakdown.get(userId);
    if (existing) {
      existing.total += entry.duration;
    } else {
      userBreakdown.set(userId, {
        name: entry.user?.name ?? "Unknown",
        total: entry.duration,
      });
    }
  }

  return (
    <div className="px-4 py-3 border-b border-border">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1">
          <Clock size={14} className="text-text-muted" />
          <span className="text-sm font-medium text-text">Time Tracking</span>
        </div>
        {totalMinutes > 0 && (
          <span className="text-xs text-text-muted">
            {formatDuration(totalMinutes)} tracked
          </span>
        )}
      </div>

      {/* Timer controls */}
      {!isViewOnly && (
        <div className="flex items-center gap-2 mb-3">
          {timerState?.isRunning ? (
            <>
              <span className="text-sm font-mono text-accent tabular-nums">
                {formatElapsed(elapsed)}
              </span>
              <button
                onClick={stopTimer}
                className="flex items-center gap-1 px-2.5 py-1 text-xs bg-danger/20 text-danger rounded-md hover:bg-danger/30 transition-colors"
              >
                <Square size={12} />
                Stop
              </button>
            </>
          ) : (
            <button
              onClick={startTimer}
              className="flex items-center gap-1 px-2.5 py-1 text-xs bg-accent/20 text-accent rounded-md hover:bg-accent/30 transition-colors"
            >
              <Play size={12} />
              Start Timer
            </button>
          )}

          <button
            onClick={() => setShowManual((v) => !v)}
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-text-muted hover:text-text rounded-md hover:bg-surface-2 transition-colors"
          >
            <Plus size={12} />
            Add Time
          </button>
        </div>
      )}

      {/* Manual entry form */}
      {showManual && (
        <div className="mb-3 p-2 bg-surface-2 rounded-md space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              <input
                type="number"
                min="0"
                value={manualHours}
                onChange={(e) => setManualHours(e.target.value)}
                placeholder="0"
                className="w-14 px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent text-center"
              />
              <span className="text-xs text-text-muted">h</span>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min="0"
                max="59"
                value={manualMinutes}
                onChange={(e) => setManualMinutes(e.target.value)}
                placeholder="0"
                className="w-14 px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent text-center"
              />
              <span className="text-xs text-text-muted">m</span>
            </div>
          </div>
          <input
            type="text"
            value={manualDescription}
            onChange={(e) => setManualDescription(e.target.value)}
            placeholder="Description (optional)"
            className="w-full px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <button
              onClick={handleManualAdd}
              disabled={createEntry.isPending}
              className="px-3 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              Add
            </button>
            <button
              onClick={() => setShowManual(false)}
              className="px-3 py-1 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Per-user breakdown */}
      {userBreakdown.size > 1 && (
        <div className="mb-2 space-y-1">
          {Array.from(userBreakdown.values()).map((u) => (
            <div key={u.name} className="flex items-center justify-between text-xs">
              <span className="text-text-muted">{u.name}</span>
              <span className="text-text-muted">{formatDuration(u.total)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Time log */}
      {entries.length > 0 && (
        <div className="space-y-1">
          {entries.map((entry) => (
            <div
              key={entry.id}
              className="flex items-center gap-2 py-1 group"
            >
              <div className="w-5 h-5 rounded-full bg-accent/30 flex items-center justify-center text-accent text-[9px] font-bold shrink-0">
                {(entry.user?.name ?? "?")[0]?.toUpperCase() ?? "?"}
              </div>
              <span className="text-sm text-text font-medium shrink-0">
                {formatDuration(entry.duration)}
              </span>
              {entry.description && (
                <span className="text-xs text-text-muted truncate flex-1">
                  {entry.description}
                </span>
              )}
              {!entry.description && <span className="flex-1" />}
              <span className="text-xs text-text-muted shrink-0">
                {new Date(entry.createdAt).toLocaleDateString()}
              </span>
              {!isViewOnly && (
                <button
                  onClick={() => deleteEntry.mutate(entry.id)}
                  className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger transition-opacity shrink-0"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {entries.length === 0 && !showManual && !timerState?.isRunning && (
        <p className="text-xs text-text-muted">No time logged yet</p>
      )}
    </div>
  );
}
