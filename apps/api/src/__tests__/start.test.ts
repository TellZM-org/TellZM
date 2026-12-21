import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const API = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

it("start.ts ends with code 1 and every problem before it loads the server", async () => {
  const run = promisify(execFile)(process.execPath, ["--import", "tsx", "src/start.ts"], {
    cwd: API,
    env: { PATH: process.env["PATH"] ?? "", REDIS_URL: "redis://127.0.0.1:1", AUTH_SECRET: "hunter2", STRIPE_SECRET_KEY: "sk_hunter2" },
    timeout: 30_000,
  });
  const failure = (await run.then(
    () => expect.unreachable("it started"),
    (err: unknown) => err,
  )) as { code: number; stdout: string; stderr: string };

  expect(failure.code).toBe(1);
  expect(failure.stdout).toBe("");
  // Nothing else: a server that had begun to load would also report the Redis it cannot reach.
  expect(failure.stderr.trim().split("\n").map((line) => line.trim().split(/[ :]/)[0])).toEqual([
    "STRIPE_SECRET_KEY",
    "TellZM",
    "DATABASE_URL",
    "APP_URL",
    "API_PUBLIC_URL",
    "ENCRYPTION_KEY",
    "AUTH_SECRET",
  ]);
  expect(failure.stderr).not.toContain("hunter2");
}, 40_000);
