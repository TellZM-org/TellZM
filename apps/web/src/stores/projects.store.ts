import { create } from "zustand";

type ProjectRecord = Record<string, unknown>;

type ProjectStore = {
  projects: Record<string, ProjectRecord>;

  setProject: (project: ProjectRecord) => void;
  removeProject: (projectId: string) => void;
  applyServerEvent: (eventType: string, payload: Record<string, unknown>) => void;
};

export const useProjectStore = create<ProjectStore>((set, get) => ({
  projects: {},

  setProject: (project) => {
    const id = project["id"] as string;
    set((state) => ({
      projects: { ...state.projects, [id]: project },
    }));
  },

  removeProject: (projectId) => {
    set((state) => {
      const { [projectId]: _, ...remaining } = state.projects;
      void _;
      return { projects: remaining };
    });
  },

  applyServerEvent: (eventType, payload) => {
    switch (eventType) {
      case "project:created": {
        const project = payload["project"] as ProjectRecord;
        if (project) get().setProject(project);
        break;
      }
      case "project:updated": {
        const projectId = payload["projectId"] as string;
        const changes = payload["changes"] as Record<string, unknown>;
        const existing = get().projects[projectId];
        if (existing && changes) {
          get().setProject({ ...existing, ...changes });
        }
        break;
      }
      case "project:deleted": {
        const projectId = payload["projectId"] as string;
        if (projectId) get().removeProject(projectId);
        break;
      }
    }
  },
}));
