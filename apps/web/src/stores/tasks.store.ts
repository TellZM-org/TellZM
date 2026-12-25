import { create } from "zustand";

type TaskRecord = Record<string, unknown>;

type PendingMove = {
  fromSection: string | null;
  sortOrder: number;
};

type TaskStore = {
  tasks: Record<string, TaskRecord>;
  tasksBySection: Record<string, string[]>;
  _pendingMoves: Record<string, PendingMove>;

  setTask: (task: TaskRecord) => void;
  setSection: (sectionId: string, taskIds: string[]) => void;
  removeTask: (taskId: string) => void;
  moveTask: (taskId: string, toSectionId: string | null, sortOrder: number) => void;
  rollbackMove: (taskId: string) => void;
  applyServerEvent: (eventType: string, payload: Record<string, unknown>) => void;
};

export const useTaskStore = create<TaskStore>((set, get) => ({
  tasks: {},
  tasksBySection: {},
  _pendingMoves: {},

  setTask: (task) => {
    const id = task["id"] as string;
    set((state) => ({
      tasks: { ...state.tasks, [id]: task },
    }));
  },

  setSection: (sectionId, taskIds) => {
    set((state) => ({
      tasksBySection: { ...state.tasksBySection, [sectionId]: taskIds },
    }));
  },

  removeTask: (taskId) => {
    set((state) => {
      const { [taskId]: _, ...remainingTasks } = state.tasks;
      void _;
      const tasksBySection = { ...state.tasksBySection };
      for (const [sectionId, ids] of Object.entries(tasksBySection)) {
        tasksBySection[sectionId] = ids.filter((id) => id !== taskId);
      }
      return { tasks: remainingTasks, tasksBySection };
    });
  },

  moveTask: (taskId, toSectionId, sortOrder) => {
    const task = get().tasks[taskId];
    if (!task) return;

    const fromSection = (task["sectionId"] as string | null) ?? null;
    const prevSortOrder = (task["sortOrder"] as number) ?? 0;

    set((state) => ({
      _pendingMoves: {
        ...state._pendingMoves,
        [taskId]: { fromSection, sortOrder: prevSortOrder },
      },
      tasks: {
        ...state.tasks,
        [taskId]: { ...task, sectionId: toSectionId, sortOrder },
      },
    }));
  },

  rollbackMove: (taskId) => {
    const pending = get()._pendingMoves[taskId];
    if (!pending) return;

    const task = get().tasks[taskId];
    if (!task) return;

    set((state) => {
      const { [taskId]: _, ...remainingPending } = state._pendingMoves;
      void _;
      return {
        _pendingMoves: remainingPending,
        tasks: {
          ...state.tasks,
          [taskId]: { ...task, sectionId: pending.fromSection, sortOrder: pending.sortOrder },
        },
      };
    });
  },

  applyServerEvent: (eventType, payload) => {
    switch (eventType) {
      case "task:created": {
        const task = payload["task"] as TaskRecord;
        if (task) get().setTask(task);
        break;
      }
      case "task:updated": {
        const taskId = payload["taskId"] as string;
        const changes = payload["changes"] as Record<string, unknown>;
        const existing = get().tasks[taskId];
        if (existing && changes) {
          get().setTask({ ...existing, ...changes });
        }
        break;
      }
      case "task:left":
      case "task:deleted": {
        const taskId = payload["taskId"] as string;
        if (taskId) get().removeTask(taskId);
        break;
      }
      case "task:moved": {
        const taskId = payload["taskId"] as string;
        const toSection = payload["toSection"] as string | null;
        const sortOrder = payload["sortOrder"] as number;
        const existing = get().tasks[taskId];
        if (existing) {
          set((state) => {
            const { [taskId]: _, ...remainingPending } = state._pendingMoves;
            void _;
            return {
              _pendingMoves: remainingPending,
              tasks: {
                ...state.tasks,
                [taskId]: { ...existing, sectionId: toSection, sortOrder },
              },
            };
          });
        }
        break;
      }
    }
  },
}));
