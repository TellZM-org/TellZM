/**
 * Next.js instrumentation hook (spec 078 T106, spec 081 T028).
 *
 * Next 14 runs `register()` on the server (nodejs) and edge builds — each
 * runtime sees only its own init via the dynamic import inside the branch
 * (NEXT_RUNTIME is constant-folded at build time, so the other branch is
 * eliminated). The client init lives in sentry.client.config.ts when cloud
 * is present, which the @sentry/nextjs webpack wrapper injects into the
 * client entry points at build time.
 *
 * Each config file initialises the SDK ONLY when its DSN variable is set,
 * so dev, tests and unreported environments stay inert.
 */
import {
  registerEdgeInstrumentation,
  registerServerInstrumentation,
} from "@edition/error-reporting";

export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") {
    await registerEdgeInstrumentation();
    return;
  }
  await registerServerInstrumentation();
}
