"use client";

import { create } from "zustand";

/** What of the guide is on the screen: nothing, the list of chapters, or a step of one chapter. */
type GuideView = { kind: "closed" } | { kind: "list"; isWelcome: boolean } | { kind: "chapter"; id: string; step: number };

type GuideState = {
  view: GuideView;
  /** Who was welcomed since the page was loaded. Asking twice would be wrong, also when the answer could not be saved. */
  welcomedUserId: string | null;
  openList: () => void;
  welcome: (userId: string) => void;
  openStep: (id: string, step: number) => void;
  close: () => void;
};

export const useGuideStore = create<GuideState>((set) => ({
  view: { kind: "closed" },
  welcomedUserId: null,
  openList: () => set({ view: { kind: "list", isWelcome: false } }),
  welcome: (userId) => set({ view: { kind: "list", isWelcome: true }, welcomedUserId: userId }),
  openStep: (id, step) => set({ view: { kind: "chapter", id, step } }),
  close: () => set({ view: { kind: "closed" } }),
}));
