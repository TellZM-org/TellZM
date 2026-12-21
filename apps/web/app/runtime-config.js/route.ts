import { readRuntimeConfig, runtimeConfigScript } from "../../src/lib/runtime-config";

/** At each request: the settings belong to the server that answers, not to the build. */
export const dynamic = "force-dynamic";

export function GET(): Response {
  return new Response(runtimeConfigScript(readRuntimeConfig()), {
    headers: { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" },
  });
}
