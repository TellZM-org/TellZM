"use client";

import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useCallback } from "react";

export function useTaskPanel() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const taskId = searchParams.get("taskId");
  const subtaskId = searchParams.get("subtaskId");

  const openTask = useCallback(
    (id: string) => {
      const params = new URLSearchParams(searchParams.toString());
      // If a task is already open and this is a subtask
      if (params.has("taskId") && !params.has("subtaskId")) {
        params.set("subtaskId", id);
      } else {
        params.set("taskId", id);
        params.delete("subtaskId");
      }
      router.push(`${pathname}?${params.toString()}`);
    },
    [searchParams, router, pathname],
  );

  const closeTask = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    if (params.has("subtaskId")) {
      params.delete("subtaskId");
    } else {
      params.delete("taskId");
      params.delete("subtaskId");
    }
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }, [searchParams, router, pathname]);

  return {
    taskId,
    subtaskId,
    isOpen: !!taskId,
    hasSubtask: !!subtaskId,
    openTask,
    closeTask,
  };
}
