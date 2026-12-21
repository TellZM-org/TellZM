import { Worker, type WorkerOptions } from "node:worker_threads";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import type { RenderRequest, RenderResult } from "./formula-engine.worker.js";

/** Tunable sandbox limits (research D6, engine-sandbox.md). */
export const FORMULA_ENGINE_CONFIG = {
  hardTimeoutMs: 2000,
  maxOldGenerationSizeMb: 128,
  maxYoungGenerationSizeMb: 16,
  outputBytes: 262144,
  inputBytes: 262144,
} as const;

export type RenderInSandboxOptions = {
  outputBytes?: number;
  hardTimeoutMs?: number;
  inputBytes?: number;
};

export type RenderServiceResult =
  | { ok: true; output: string }
  | {
      ok: false;
      code: "TEMPLATE_ERROR" | "LIMIT_EXCEEDED" | "SANDBOX_BLOCKED" | "RUNTIME_ERROR";
      message: string;
      line?: number;
    };

const WORKER_URL = new URL(
  process.env.VITEST ? "./formula-engine.worker.ts" : "./formula-engine.worker.js",
  import.meta.url,
);

function startWorker(options: WorkerOptions): Worker {
  if (!process.env.VITEST) return new Worker(WORKER_URL, options);
  // Node 20 cannot start a TypeScript file as a worker, not even with `--import tsx`.
  const start = `import("tsx/esm/api").then(({ register }) => { register(); return import(${JSON.stringify(WORKER_URL.href)}); })`;
  return new Worker(start, { ...options, eval: true });
}

const BLOCKED_TEMPLATE_PATTERNS: RegExp[] = [
  /\brequire\s*\(/,
  /\bprocess\s*\./,
  /\bprocess\s*\[/,
  /\bglobal\s*\./,
  /\bglobalThis\b/,
  /\b__proto__\b/,
  /\bconstructor\s*\[/,
  /\bFunction\s*\(/,
  /\beval\s*\(/,
  /\bimport\s*\(/,
  /\bchild_process\b/,
  /\bfs\s*\./,
];

function estimateInputBytes(template: string, variables: Record<string, unknown>): number {
  return Buffer.byteLength(JSON.stringify({ template, variables }), "utf8");
}

function detectBlockedTemplate(template: string): string | null {
  for (const pattern of BLOCKED_TEMPLATE_PATTERNS) {
    if (pattern.test(template)) {
      return "Template uses a disallowed construct";
    }
  }
  return null;
}

function mapWorkerResult(result: RenderResult): RenderServiceResult {
  if (result.ok) return result;

  if (result.code === "OUTPUT_TOO_LARGE") {
    return {
      ok: false,
      code: "LIMIT_EXCEEDED",
      message: result.message,
    };
  }

  if (result.code === "RUNTIME_ERROR") {
    const lower = result.message.toLowerCase();
    if (lower.includes("disallowed")) {
      return {
        ok: false,
        code: "SANDBOX_BLOCKED",
        message: result.message,
      };
    }
    if (/stack|recursion|range span exceeds/i.test(result.message)) {
      return {
        ok: false,
        code: "LIMIT_EXCEEDED",
        message: result.message,
      };
    }
  }

  return {
    ok: false,
    code: result.code === "TEMPLATE_ERROR" ? "TEMPLATE_ERROR" : "RUNTIME_ERROR",
    message: result.message,
    line: result.line,
  };
}

export async function renderInSandbox(
  template: string,
  variables: Record<string, unknown>,
  opts?: RenderInSandboxOptions,
): Promise<RenderServiceResult> {
  const inputBytes = opts?.inputBytes ?? FORMULA_ENGINE_CONFIG.inputBytes;
  const outputBytes = opts?.outputBytes ?? FORMULA_ENGINE_CONFIG.outputBytes;
  const hardTimeoutMs = opts?.hardTimeoutMs ?? FORMULA_ENGINE_CONFIG.hardTimeoutMs;

  if (estimateInputBytes(template, variables) > inputBytes) {
    return {
      ok: false,
      code: "LIMIT_EXCEEDED",
      message: "Template and variables exceed the input size limit",
    };
  }

  const blocked = detectBlockedTemplate(template);
  if (blocked) {
    return {
      ok: false,
      code: "SANDBOX_BLOCKED",
      message: blocked,
    };
  }

  const request: RenderRequest = {
    template,
    variables,
    limits: { outputBytes },
  };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: RenderServiceResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const worker = startWorker({
      resourceLimits: {
        maxOldGenerationSizeMb: FORMULA_ENGINE_CONFIG.maxOldGenerationSizeMb,
        maxYoungGenerationSizeMb: FORMULA_ENGINE_CONFIG.maxYoungGenerationSizeMb,
      },
    });

    const timer = setTimeout(() => {
      fireAndForget(worker.terminate(), "formula:worker-terminate");
      finish({
        ok: false,
        code: "LIMIT_EXCEEDED",
        message: "Render exceeded the time limit",
      });
    }, hardTimeoutMs);

    worker.once("message", (result: RenderResult) => {
      fireAndForget(worker.terminate(), "formula:worker-terminate");
      finish(mapWorkerResult(result));
    });

    worker.once("error", () => {
      fireAndForget(worker.terminate(), "formula:worker-terminate");
      finish({
        ok: false,
        code: "RUNTIME_ERROR",
        message: "Sandbox worker failed",
      });
    });

    worker.once("exit", (code) => {
      if (code !== 0 && !settled) {
        finish({
          ok: false,
          code: "LIMIT_EXCEEDED",
          message: "Render exceeded resource limits",
        });
      }
    });

    worker.postMessage(request);
  });
}
