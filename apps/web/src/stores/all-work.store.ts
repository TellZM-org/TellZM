import { create } from "zustand";
import type { AllWorkPreference } from "@axon/shared-types";
import { ALL_WORK_PREFERENCE_DEFAULTS } from "@axon/shared-types";

type AllWorkStore = AllWorkPreference & {
  toggleSections: () => void;
  toggleSubSections: () => void;
  toggleTasks: () => void;
  toggleProjectCollapse: (id: string) => void;
  toggleSectionCollapse: (id: string) => void;
  setFilter: <K extends keyof AllWorkPreference["filters"]>(
    key: K,
    value: AllWorkPreference["filters"][K],
  ) => void;
  setSort: (sort: AllWorkPreference["sort"]) => void;
  setVisibleColumns: (columns: string[]) => void;
  hydrateFromPreference: (pref: AllWorkPreference | null) => void;
  toPreference: () => AllWorkPreference;
};

function toggleInArray(arr: string[], id: string): string[] {
  return arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];
}

export const useAllWorkStore = create<AllWorkStore>((set, get) => ({
  ...ALL_WORK_PREFERENCE_DEFAULTS,

  toggleSections: () => set((s) => ({ showSections: !s.showSections })),
  toggleSubSections: () => set((s) => ({ showSubSections: !s.showSubSections })),
  toggleTasks: () => set((s) => ({ showTasks: !s.showTasks })),

  toggleProjectCollapse: (id) =>
    set((s) => ({ collapsedProjectIds: toggleInArray(s.collapsedProjectIds, id) })),
  toggleSectionCollapse: (id) =>
    set((s) => ({ collapsedSectionIds: toggleInArray(s.collapsedSectionIds, id) })),

  setFilter: (key, value) =>
    set((s) => ({ filters: { ...s.filters, [key]: value } })),
  setSort: (sort) => set({ sort }),
  setVisibleColumns: (columns) => set({ visibleColumns: columns }),

  hydrateFromPreference: (pref) => {
    if (!pref) return;
    set({
      showSections: pref.showSections ?? true,
      showSubSections: pref.showSubSections ?? true,
      showTasks: pref.showTasks ?? true,
      collapsedProjectIds: pref.collapsedProjectIds ?? [],
      collapsedSectionIds: pref.collapsedSectionIds ?? [],
      filters: { ...ALL_WORK_PREFERENCE_DEFAULTS.filters, ...pref.filters },
      sort: pref.sort ?? ALL_WORK_PREFERENCE_DEFAULTS.sort,
      visibleColumns: pref.visibleColumns,
    });
  },

  toPreference: () => {
    const s = get();
    return {
      showSections: s.showSections,
      showSubSections: s.showSubSections,
      showTasks: s.showTasks,
      collapsedProjectIds: s.collapsedProjectIds,
      collapsedSectionIds: s.collapsedSectionIds,
      filters: s.filters,
      sort: s.sort,
      visibleColumns: s.visibleColumns,
    };
  },
}));
