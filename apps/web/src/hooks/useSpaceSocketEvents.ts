"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSocketEvent } from "../lib/socket";

/**
 * Live updates for space entry comments (spec 043). The API emits
 * `space:comment_added` to the entry's workspace room after commit.
 */
export function useSpaceSocketEvents(): void {
  const queryClient = useQueryClient();

  useSocketEvent("space:comment_added", (payload) => {
    const spaceId = payload["spaceId"];
    const entryId = payload["entryId"];
    if (typeof spaceId !== "string" || typeof entryId !== "string") return;
    void queryClient.invalidateQueries({ queryKey: ["spaceComments", spaceId, entryId] });
    void queryClient.invalidateQueries({ queryKey: ["spaceEntries", spaceId] });
  });
}
