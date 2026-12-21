import { create } from "zustand";

export type ProcessLibraryFilters = {
  archived: boolean;
  teamId: string | null;
  cadence: string | null;
  sort: "name" | "updatedAt" | "createdAt";
  order: "asc" | "desc";
};

type ProcessStore = {
  filters: ProcessLibraryFilters;
  setFilter: <K extends keyof ProcessLibraryFilters>(key: K, value: ProcessLibraryFilters[K]) => void;
  resetFilters: () => void;
};

const DEFAULTS: ProcessLibraryFilters = {
  archived: false,
  teamId: null,
  cadence: null,
  sort: "updatedAt",
  order: "desc",
};

export const useProcessStore = create<ProcessStore>((set) => ({
  filters: { ...DEFAULTS },
  setFilter: (key, value) =>
    set((state) => ({ filters: { ...state.filters, [key]: value } })),
  resetFilters: () => set({ filters: { ...DEFAULTS } }),
}));
