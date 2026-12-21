import { create } from "zustand";

type PresenceState = {
  userId: string;
  view: string | null;
  taskId: string | null;
  lastSeen: number;
};

type WorkspaceStore = {
  currentWorkspace: Record<string, unknown> | null;
  members: Record<string, unknown>[];
  presence: Record<string, PresenceState>;

  setWorkspace: (workspace: Record<string, unknown>) => void;
  setMembers: (members: Record<string, unknown>[]) => void;
  setPresence: (userId: string, data: { view: string | null; taskId?: string | null }) => void;
  clearPresence: (userId: string) => void;
  cleanStalePresence: (maxAgeMs: number) => void;
};

export const useWorkspaceStore = create<WorkspaceStore>((set) => ({
  currentWorkspace: null,
  members: [],
  presence: {},

  setWorkspace: (workspace) => set({ currentWorkspace: workspace }),
  setMembers: (members) => set({ members }),

  setPresence: (userId, data) => {
    set((state) => ({
      presence: {
        ...state.presence,
        [userId]: {
          userId,
          view: data.view,
          taskId: data.taskId ?? null,
          lastSeen: Date.now(),
        },
      },
    }));
  },

  clearPresence: (userId) => {
    set((state) => {
      const { [userId]: _, ...remaining } = state.presence;
      void _;
      return { presence: remaining };
    });
  },

  cleanStalePresence: (maxAgeMs) => {
    const now = Date.now();
    set((state) => {
      const presence: Record<string, PresenceState> = {};
      for (const [userId, p] of Object.entries(state.presence)) {
        if (now - p.lastSeen < maxAgeMs) {
          presence[userId] = p;
        }
      }
      return { presence };
    });
  },
}));
