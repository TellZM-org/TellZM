"use client";

/**
 * useTriggerDraft — fetch + mutations + live co-edit for a workspace-shared
 * FormProcessTemplate draft. Phase 4 (US2) wires:
 *   - Socket subscription for `draft:updated`/`draft:submitted`/`draft:discarded`/`draft:revision_restored`
 *   - 5s autosave debounce on the dirty set
 *   - Per-field local-edit timestamp + focused-field exemption (research D7)
 *   - Typing presence emit (US4 — research D9)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { getSocket } from "../lib/socket";
import type {
  DraftFieldUpdate,
  DraftFieldUpdateWithAttribution,
  DraftPayload,
  DraftSubmitResponse,
} from "@axon/shared-types";

const draftKeys = {
  one: (draftId: string) => ["draft", draftId] as const,
};

const AUTOSAVE_IDLE_MS = 4_000;

/** "stage:field" in its two parts. */
const splitKey = (key: string): [string, string] => {
  const at = key.indexOf(":");
  return [key.slice(0, at), key.slice(at + 1)];
};

type RemoteFieldUpdate = {
  draftId: string;
  fieldUpdates: DraftFieldUpdateWithAttribution[];
  lastEditedBy: { id: string; name: string | null };
  savedAt: string;
};

type SubmittedEvent = { draftId: string; instanceId: string; by: { id: string; name: string | null } };
type DiscardedEvent = { draftId: string; by: { id: string; name: string | null } };
type TypingEvent = { draftId: string; stageRef: string; fieldKey: string; isTyping: boolean; by: { id: string; name: string | null } };

export function useTriggerDraft(draftId: string | undefined) {
  // The draft that was sent or thrown away: it is gone on the server, so it is not fetched again.
  // Held per id, so another draft opened in the same screen still loads.
  const [closedDraftId, setClosedDraftId] = useState<string | null>(null);
  const draftClosed = !!draftId && closedDraftId === draftId;
  const setDraftClosed = (closed: boolean) => setClosedDraftId(closed ? (draftId ?? null) : null);
  const enabled = !!draftId && !draftClosed;
  const qc = useQueryClient();

  // ─── Server state ────────────────────────────────────────────────────

  const draftQuery = useQuery({
    queryKey: draftKeys.one(draftId ?? ""),
    queryFn: () => api.get<DraftPayload | null>(`/drafts/${draftId}`),
    enabled,
  });

  const patchMutation = useMutation({
    mutationFn: (fields: DraftFieldUpdate[]) =>
      api.patch<{ draftId: string; savedAt: string; appliedFields: number; droppedFields: number }>(
        `/drafts/${draftId}/fields`,
        { fields },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: draftKeys.one(draftId ?? "") });
    },
  });

  const submitMutation = useMutation({
    mutationFn: () => api.post<DraftSubmitResponse>(`/drafts/${draftId}/submit`),
    onSuccess: () => {
      setDraftClosed(true);
      if (draftId) qc.removeQueries({ queryKey: draftKeys.one(draftId) });
    },
  });

  const discardMutation = useMutation({
    mutationFn: () => api.delete<{ discarded: true }>(`/drafts/${draftId}`),
    onSuccess: () => {
      setDraftClosed(true);
      if (draftId) qc.removeQueries({ queryKey: draftKeys.one(draftId) });
    },
  });

  // ─── Local working state for the editor ──────────────────────────────

  const [localValues, setLocalValues] = useState<Record<string, Record<string, unknown>>>({});
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(new Set());
  const localEditAtRef = useRef<Map<string, number>>(new Map()); // "stage:field" → ms
  const focusedFieldRef = useRef<string | null>(null);
  const [coEditors, setCoEditors] = useState<Map<string, { name: string | null; lastSeenAt: number }>>(new Map());
  const [typingByField, setTypingByField] = useState<Map<string, { name: string | null }>>(new Map());

  // What is on screen right now, for callbacks that outlive a render.
  const valuesRef = useRef(localValues);
  valuesRef.current = localValues;
  const dirtyRef = useRef(dirtyFields);
  dirtyRef.current = dirtyFields;

  // The server's values, except for what the person typed and is not saved yet.
  useEffect(() => {
    const server = draftQuery.data?.values;
    if (!server) return;
    setLocalValues((prev) => {
      const next = { ...server };
      for (const key of dirtyRef.current) {
        const [stageRef, fieldKey] = splitKey(key);
        next[stageRef] = { ...next[stageRef], [fieldKey]: prev[stageRef]?.[fieldKey] };
      }
      return next;
    });
  }, [draftQuery.data?.id, draftQuery.data?.updatedAt]);

  // ─── Field change handler — used by the editor on every keystroke ────

  const setFieldValue = useCallback((
    stageRef: string,
    fieldKey: string,
    value: unknown,
    pickedExtra?: Record<string, unknown>,
    fields?: Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>,
  ) => {
    const prefillTargets: string[] = [];
    setLocalValues((prev) => {
      const stage = { ...(prev[stageRef] ?? {}), [fieldKey]: value };
      // Apply prefill / clear cascades within the same stage based on fields
      // metadata supplied by the editor (where the form schema is loaded).
      for (const f of fields ?? []) {
        const cs = f.cascadeRules;
        if (!cs?.length) continue;
        for (const c of cs) {
          if (c.parentFieldKey !== fieldKey) continue;
          const isPrefill = c.prefillFromExtra !== undefined;
          if (isPrefill) {
            const alias = c.prefillFromExtra ?? "";
            if (alias && pickedExtra && alias in pickedExtra) {
              stage[f.key] = pickedExtra[alias] as unknown;
              prefillTargets.push(f.key);
            } else if (value === "" || value === null || value === undefined) {
              stage[f.key] = f.type === "multi_select" ? [] : "";
              prefillTargets.push(f.key);
            }
          } else {
            stage[f.key] = f.type === "multi_select" ? [] : "";
          }
        }
      }
      return { ...prev, [stageRef]: stage };
    });
    setDirtyFields((s) => {
      const next = new Set(s);
      next.add(`${stageRef}:${fieldKey}`);
      for (const k of prefillTargets) next.add(`${stageRef}:${k}`);
      return next;
    });
    const now = Date.now();
    localEditAtRef.current.set(`${stageRef}:${fieldKey}`, now);
    for (const k of prefillTargets) localEditAtRef.current.set(`${stageRef}:${k}`, now);
  }, []);

  const setFocusedField = useCallback((stageRef: string | null, fieldKey: string | null) => {
    focusedFieldRef.current = stageRef && fieldKey ? `${stageRef}:${fieldKey}` : null;
  }, []);

  // ─── Autosave debounce ───────────────────────────────────────────────

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (dirtyFields.size === 0) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      void flushDirty().catch(() => undefined); // the page shows the error; the fields stay unsaved
    }, AUTOSAVE_IDLE_MS);
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyFields, localValues]);

  /** Set when the draft was submitted or discarded: there is nothing left to save to. */
  const closedRef = useRef(false);
  const { mutateAsync: patchFields } = patchMutation;

  const flushDirty = useCallback(async () => {
    const keys = Array.from(dirtyRef.current);
    if (keys.length === 0 || closedRef.current) return;
    const sent = valuesRef.current;
    const valueIn = (values: typeof sent, key: string): unknown => {
      const [stageRef, fieldKey] = splitKey(key);
      return values[stageRef]?.[fieldKey];
    };
    await patchFields(keys.map((key): DraftFieldUpdate => {
      const [stageRef, fieldKey] = splitKey(key);
      return { stageRef, fieldKey, value: valueIn(sent, key) ?? null };
    }));
    // A field that was typed in again while the save was on its way is still to be saved.
    setDirtyFields((prev) => new Set(
      Array.from(prev).filter((key) => !keys.includes(key) || valueIn(valuesRef.current, key) !== valueIn(sent, key)),
    ));
  }, [patchFields]);

  const manualSave = useCallback(async () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    await flushDirty();
  }, [flushDirty]);

  /** Saves what is still waiting, then submits. A second click while that runs does nothing more. */
  const submittingRef = useRef<Promise<DraftSubmitResponse> | null>(null);
  const submitWithFlush = (): Promise<DraftSubmitResponse> => {
    submittingRef.current ??= (async () => {
      await manualSave();
      const result = await submitMutation.mutateAsync();
      closedRef.current = true;
      setDraftClosed(true);
      return result;
    })().finally(() => { submittingRef.current = null; });
    return submittingRef.current;
  };

  const discard = async (): Promise<void> => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    await discardMutation.mutateAsync();
    closedRef.current = true;
  };

  // Leaving the page saves what is still waiting; closing the tab asks first.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current.size === 0 || closedRef.current) return;
      e.preventDefault();
      void flushDirty().catch(() => undefined);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      void flushDirty().catch(() => undefined);
    };
  }, [draftId, flushDirty]);

  // ─── Socket subscription — live refresh ──────────────────────────────

  // Join the draft room when we know the draft id.
  useEffect(() => {
    if (!draftId) return;
    const socket = getSocket();
    if (!socket) return;
    socket.emit("draft:join", { draftId });
    return () => {
      socket.emit("draft:leave", { draftId });
    };
  }, [draftId]);

  // Apply remote field updates with focused-field exemption.
  useEffect(() => {
    if (!draftId) return;
    const socket = getSocket();
    if (!socket) return;

    const onUpdated = (data: RemoteFieldUpdate) => {
      if (!data?.draftId || data.draftId !== draftId) return;
      const remoteAt = new Date(data.savedAt).getTime();
      setLocalValues((prev) => {
        const next = { ...prev };
        for (const u of data.fieldUpdates) {
          const key = `${u.stageRef}:${u.fieldKey}`;
          const localAt = localEditAtRef.current.get(key) ?? 0;
          // Skip: this field is dirty AND currently focused — keep local typing.
          if (localAt > remoteAt && focusedFieldRef.current === key) {
            continue;
          }
          if (!next[u.stageRef]) next[u.stageRef] = {};
          next[u.stageRef] = { ...next[u.stageRef], [u.fieldKey]: u.value };
          // Drop dirty marker — server has authoritative copy now.
          setDirtyFields((s) => {
            if (!s.has(key)) return s;
            const ns = new Set(s);
            ns.delete(key);
            return ns;
          });
        }
        return next;
      });
      // Track co-editor presence by their last-save signal.
      setCoEditors((m) => {
        const next = new Map(m);
        if (data.lastEditedBy?.id) {
          next.set(data.lastEditedBy.id, { name: data.lastEditedBy.name, lastSeenAt: Date.now() });
        }
        return next;
      });
      // Update the React Query cache so DraftStatusBar reflects new updatedAt + lastEditedBy.
      qc.setQueryData(draftKeys.one(draftId ?? ""), (old: DraftPayload | null | undefined) => {
        if (!old) return old;
        const newValues = { ...old.values };
        for (const u of data.fieldUpdates) {
          if (!newValues[u.stageRef]) newValues[u.stageRef] = {};
          newValues[u.stageRef] = { ...newValues[u.stageRef], [u.fieldKey]: u.value };
        }
        return {
          ...old,
          values: newValues,
          updatedAt: data.savedAt,
          lastEditedBy: data.lastEditedBy,
        };
      });
    };

    const onSubmitted = (data: SubmittedEvent) => {
      if (!data?.draftId || data.draftId !== draftId) return;
      closedRef.current = true;
      setDraftClosed(true);
      if (draftId) qc.removeQueries({ queryKey: draftKeys.one(draftId) });
    };

    const onDiscarded = (data: DiscardedEvent) => {
      if (!data?.draftId || data.draftId !== draftId) return;
      // Reset local state — draft is gone.
      setLocalValues({});
      setDirtyFields(new Set());
      closedRef.current = true;
      setDraftClosed(true);
      if (draftId) qc.removeQueries({ queryKey: draftKeys.one(draftId) });
    };

    const onTyping = (data: TypingEvent) => {
      if (!data?.draftId || data.draftId !== draftId) return;
      const key = `${data.stageRef}:${data.fieldKey}`;
      setTypingByField((m) => {
        const next = new Map(m);
        if (data.isTyping) {
          next.set(key, { name: data.by?.name ?? null });
        } else {
          next.delete(key);
        }
        return next;
      });
    };

    socket.on("draft:updated", onUpdated);
    socket.on("draft:submitted", onSubmitted);
    socket.on("draft:discarded", onDiscarded);
    socket.on("draft:typing", onTyping);
    return () => {
      socket.off("draft:updated", onUpdated);
      socket.off("draft:submitted", onSubmitted);
      socket.off("draft:discarded", onDiscarded);
      socket.off("draft:typing", onTyping);
    };
  }, [draftId, qc]);

  // ─── Typing presence emit (US4) ──────────────────────────────────────

  const typingEmittedRef = useRef<Map<string, number>>(new Map()); // key → last emit at
  const typingClearTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const emitTyping = useCallback((stageRef: string, fieldKey: string) => {
    if (!draftId) return;
    const socket = getSocket();
    if (!socket) return;
    const key = `${stageRef}:${fieldKey}`;
    const lastEmit = typingEmittedRef.current.get(key) ?? 0;
    const now = Date.now();
    if (now - lastEmit > 1000) {
      socket.emit("draft:typing", { draftId, stageRef, fieldKey, isTyping: true });
      typingEmittedRef.current.set(key, now);
    }
    // Schedule a "stopped typing" emit 3s after last keystroke.
    const existing = typingClearTimersRef.current.get(key);
    if (existing) clearTimeout(existing);
    typingClearTimersRef.current.set(
      key,
      setTimeout(() => {
        socket.emit("draft:typing", { draftId, stageRef, fieldKey, isTyping: false });
        typingEmittedRef.current.delete(key);
        typingClearTimersRef.current.delete(key);
      }, 3000),
    );
  }, [draftId]);

  // ─── Returned API ─────────────────────────────────────────────────────

  return {
    draftQuery,
    submitMutation,
    discardMutation,
    patchMutation,
    // Editor-friendly:
    localValues,
    dirtyCount: dirtyFields.size,
    setFieldValue,
    setFocusedField,
    manualSave,
    submitWithFlush,
    discard,
    emitTyping,
    coEditors: useMemo(() => Array.from(coEditors.entries()).map(([id, v]) => ({ id, ...v })), [coEditors]),
    typingByField,
  };
}
