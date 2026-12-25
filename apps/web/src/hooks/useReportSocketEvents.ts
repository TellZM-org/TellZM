"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSocketEvent } from "../lib/socket";
import { qk } from "../lib/queryKeys";

/**
 * `report:updated` (spec 084): saving was turned on, changed, paused or turned off, or figures were saved. The event
 * names the report only. What is on the screen is read again, with the access of the person who looks.
 */
export function useReportSocketEvents(): void {
  const queryClient = useQueryClient();

  useSocketEvent("report:updated", (payload) => {
    const reportId = payload["reportId"];
    if (typeof reportId !== "string") return;
    void queryClient.invalidateQueries({ queryKey: qk.reportHistory(reportId) });
  });
}
