'use client';

import { create } from 'zustand';

type FilterStore = {
  filters: Record<string, unknown>;
  setFilter: (key: string, value: unknown) => void;
  removeFilter: (key: string) => void;
  clearAll: () => void;
};

export const useFilterStore = create<FilterStore>((set) => ({
  filters: {},

  setFilter: (key, value) =>
    set((state) => ({
      filters: { ...state.filters, [key]: value },
    })),

  removeFilter: (key) =>
    set((state) => {
      const { [key]: _, ...rest } = state.filters;
      void _;
      return { filters: rest };
    }),

  clearAll: () => set({ filters: {} }),
}));
