/**
 * Fire-and-forget helper (spec 078 T103, research R18).
 *
 * A detached promise (called for its side effect, result ignored) that
 * rejects with no handler becomes an unhandled rejection. index.ts's
 * `unhandledRejection` handler keeps the process alive, but the error used
 * to be invisible to the error reporter — every `void promise` call site
 * now wraps its promise here instead, so the failure is caught at the site
 * that caused it, logged with a label that names the operation, and
 * reported through the scrubbed reporter (lib/instrument.ts, inert without
 * a DSN).
 *
 * Mirrors lib/worker-factory.ts's reporting idiom: console always, reporter
 * additionally when configured. Reporting itself must never throw.
 */
import { reportError } from "./instrument.js";

export function fireAndForget(promise: Promise<unknown>, label: string): void {
  promise.catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(`[fire-and-forget] ${label} failed:`, err);
    try {
      reportError(err, { tags: { kind: "fire_and_forget", label } });
    } catch {
      // a reporting failure must never become a new unhandled rejection
    }
  });
}
