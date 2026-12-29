import { isWorkRefusal } from "@axon/shared-types";

/**
 * The one place that shows a refused change of a task, project or section (spec 088, FR-033). Every request reports its
 * failure here, and the toasts listen: no screen has to think of it, and none can forget it.
 */
type Listener = (message: string) => void;
let listener: Listener | null = null;

/** Returns how to stop listening. */
export function onWorkRefusal(next: Listener): () => void {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}

export function reportWorkRefusal(message: unknown): void {
  if (typeof message === "string" && isWorkRefusal(message)) listener?.(message);
}
