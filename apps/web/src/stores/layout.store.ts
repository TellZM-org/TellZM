"use client";

import { create } from "zustand";

/**
 * Lightweight UI state for the app shell.
 *
 * `fullScreen=true` causes the global Sidebar + TopBar to hide so the active
 * page can take over the entire viewport. Used by the whiteboard and diagram
 * detail editors where their own header bar replaces both global chromes.
 */
/**
 * `contentFocus=true` means a detail view wants the full page width: the global
 * Sidebar renders collapsed and any contextual sidebar (e.g. the space entry
 * list) hides itself. Unlike `fullScreen` it keeps the TopBar, so breadcrumbs
 * and navigation stay reachable — and it never writes to the user's own
 * sidebar-collapse preference, so their choice survives closing the detail view.
 */
type LayoutState = {
  fullScreen: boolean;
  setFullScreen: (v: boolean) => void;
  contentFocus: boolean;
  setContentFocus: (v: boolean) => void;
};

export const useLayoutStore = create<LayoutState>((set) => ({
  fullScreen: false,
  setFullScreen: (v) => set({ fullScreen: v }),
  contentFocus: false,
  setContentFocus: (v) => set({ contentFocus: v }),
}));
