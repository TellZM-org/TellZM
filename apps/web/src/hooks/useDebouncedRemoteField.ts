"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * A text field whose value is stored on the server: what is typed stands at once, is saved after a pause, when the
 * field is left and when the page closes. An answer of the server never replaces text that is being typed.
 */
export function useDebouncedRemoteField({
  remoteValue,
  onPersist,
  delayMs = 600,
}: {
  remoteValue: string;
  /** Return the promise of the save: then a failure keeps the text and shows in `saveError`. */
  onPersist: (value: string) => unknown;
  delayMs?: number;
}) {
  const [value, setLocal] = useState(remoteValue);
  const [saveError, setSaveError] = useState<string | null>(null);
  const focused = useRef(false);
  const unsaved = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const persist = useRef(onPersist);
  persist.current = onPersist;
  const remote = useRef(remoteValue);
  remote.current = remoteValue;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const text = unsaved.current;
    unsaved.current = null;
    if (text === null) return;
    void Promise.resolve(persist.current(text))
      .then(() => setSaveError(null))
      .catch((err: unknown) => {
        // Kept for the next try, unless something newer was typed meanwhile.
        unsaved.current ??= text;
        setSaveError(err instanceof Error ? err.message : "Your changes could not be saved");
      });
  }, []);

  useEffect(() => {
    if (!focused.current && unsaved.current === null) setLocal(remoteValue);
  }, [remoteValue]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush]);

  const inputProps = {
    value,
    onChange: (event: ChangeEvent<Field>) => {
      setLocal(event.target.value);
      setSaveError(null);
      unsaved.current = event.target.value;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    },
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
      if (unsaved.current === null) setLocal(remote.current);
      else flush();
    },
  };
  return { value, inputProps, saveError };
}
