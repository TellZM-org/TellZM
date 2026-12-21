"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { patchForDirtyStages } from "./working-values-patch";

const PAUSE_MS = 2_000;

/**
 * Saves what is typed in the stages of a process: after a pause, when the page is left, and on
 * `save()`. Saves run one after the other, so an older text never arrives after a newer one.
 */
export function useStageAutosave(
  instanceId: string,
  values: Record<string, Record<string, unknown>>,
  dirtyStages: Set<string>,
  setDirtyStages: Dispatch<SetStateAction<Set<string>>>,
) {
  const qc = useQueryClient();
  const latest = useRef({ values, dirtyStages });
  latest.current = { values, dirtyStages };

  const { mutateAsync, isPending, isSuccess, error } = useMutation({
    mutationFn: (stages: Record<string, Record<string, unknown>>) =>
      api.patch(`/form-process-instances/${instanceId}/working-values`, { values: stages }),
    onSuccess: (_data, sent) => {
      // A stage that was typed in again while the save was on its way is still to be saved.
      const open = new Set([...latest.current.dirtyStages].filter((ref) => latest.current.values[ref] !== sent[ref]));
      latest.current.dirtyStages = open;
      setDirtyStages(open);
      void qc.invalidateQueries({ queryKey: ["form-process", "instance", instanceId] });
    },
  });

  const last = useRef<Promise<void>>(Promise.resolve());
  const save = useCallback((): Promise<void> => {
    last.current = last.current
      .catch(() => undefined)
      .then(async () => {
        const stages = patchForDirtyStages(latest.current.values, latest.current.dirtyStages);
        if (Object.keys(stages).length > 0) await mutateAsync(stages);
      });
    return last.current;
  }, [mutateAsync]);

  useEffect(() => {
    if (dirtyStages.size === 0) return;
    const timer = setTimeout(() => void save().catch(() => undefined), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [dirtyStages, values, save]);

  useEffect(() => {
    const saveNow = () => void save().catch(() => undefined);
    const onHide = () => {
      if (document.visibilityState === "hidden") saveNow();
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (latest.current.dirtyStages.size === 0) return;
      saveNow();
      e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
      saveNow();
    };
  }, [save]);

  return { save, isSaving: isPending, hasSaved: isSuccess, error };
}
