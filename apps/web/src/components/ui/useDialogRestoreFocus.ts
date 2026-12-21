import { useCallback, useState, type RefObject } from "react";

/**
 * Where focus goes when a dialog closes: back to the control that was focused
 * when the dialog first rendered (the opener), or to `fallbackRef` when that
 * control is gone (its row was removed, its menu closed). Neither there →
 * Radix's own behaviour is left alone.
 */
export function useDialogRestoreFocus(fallbackRef?: RefObject<HTMLElement | null>) {
  const [opener] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    const el = document.activeElement;
    return el instanceof HTMLElement && el !== document.body ? el : null;
  });

  const onCloseAutoFocus = useCallback(
    (event: Event) => {
      const target = opener?.isConnected ? opener : fallbackRef?.current?.isConnected ? fallbackRef.current : null;
      if (!target) return;
      event.preventDefault();
      target.focus({ preventScroll: true });
    },
    [opener, fallbackRef],
  );

  return { onCloseAutoFocus };
}
