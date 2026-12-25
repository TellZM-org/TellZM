import { PrismaClient } from "@prisma/client";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { parseRedisUrl } from "../../lib/redis-connection.js";
import { builtIn, registerSchedule, type ScheduleDefinition } from "../../lib/schedules.js";
import { runSchedules } from "../commands/schedules.js";
import { runCli } from "../run.js";

const PREFIX = `axon-schedules-cli-${process.pid}`;
const QUEUE = `schedules-cli-${process.pid}`;

const TICK = builtIn({
  queue: QUEUE,
  name: "tick",
  jobId: "tick",
  data: { kind: "tick" },
  timing: { every: 60_000 },
  options: { removeOnComplete: 5, removeOnFail: 5 },
});
// Stored, but not in the list the command compares with: it shows as unexpected.
const OTHER = builtIn({ queue: QUEUE, name: "other", jobId: "other", data: {}, timing: { every: 60_000 } });

const UNREACHABLE =
  "The schedules could not be compared. Most likely Redis or the database cannot be reached. Nothing was changed.";

let redis: Redis | null = null;
const opened: { close(): Promise<unknown> }[] = [];

function redisUrl(): string {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the test setup starts Redis and exports it");
  return url;
}

function client(): Redis {
  redis ??= new Redis(redisUrl());
  return redis;
}

function queue(): Queue {
  const created = new Queue(QUEUE, { connection: parseRedisUrl(redisUrl()), prefix: PREFIX });
  opened.push(created);
  return created;
}

function deps(schedules: readonly ScheduleDefinition[]) {
  return { schedules, redisUrl: redisUrl(), prefix: PREFIX };
}

function run(args: string[], schedules: readonly ScheduleDefinition[] = [TICK]) {
  return runSchedules(prisma, args, deps(schedules));
}

/** Every key under the test prefix, with its serialised value, in key order. */
async function dumpAll(): Promise<[string, string][]> {
  const keys = (await client().keys(`${PREFIX}:*`)).sort();
  const dumps: [string, string][] = [];
  for (const key of keys) dumps.push([key, await client().dump(key)]);
  return dumps;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((created) => created.close()));
});

afterAll(async () => {
  await redis?.quit();
  redis = null;
});

describe("tellzm schedules: the answer and the exit code", () => {
  it("text: says so when everything is ok, and exits 0", async () => {
    await registerSchedule(queue(), TICK);
    const result = await run([]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("1 built-in schedules, 0 Google Sheets syncs");
    expect(result.stdout).toContain("1 ok, 0 incomplete, 0 missing, 0 unexpected, 0 failed");
    expect(result.stdout).not.toMatch(/^(missing|unexpected|incomplete|failed)\s/m);
    expect(result.stderr).toBeUndefined();
  });

  it("text: lists what is not ok, and exits 1", async () => {
    await registerSchedule(queue(), OTHER);
    const result = await run([]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(new RegExp(`^missing\\s+${QUEUE}\\s+tick\\s+every 1 min`, "m"));
    expect(result.stdout).toMatch(new RegExp(`^unexpected\\s+${QUEUE}\\s+other\\s+every 1 min`, "m"));
    expect(result.stdout).toContain("0 ok, 0 incomplete, 1 missing, 1 unexpected, 0 failed");
  });

  it("json: prints the comparison, and exits 0 when everything is ok", async () => {
    await registerSchedule(queue(), TICK);
    const result = await run(["--json"]);
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout!) as { counts: Record<string, number>; findings: { state: string }[] };
    expect(report.counts).toEqual({ ok: 1, incomplete: 0, missing: 0, unexpected: 0, failed: 0 });
    expect(report.findings.map((finding) => finding.state)).toEqual(["ok"]);
  });

  it("json: exits 1 when something is not ok", async () => {
    await registerSchedule(queue(), OTHER);
    const result = await run(["--json"]);
    expect(result.exitCode).toBe(1);
    const report = JSON.parse(result.stdout!) as { counts: Record<string, number> };
    expect(report.counts).toEqual({ ok: 0, incomplete: 0, missing: 1, unexpected: 1, failed: 0 });
  });

  it("exits 2 with the usage for a wrong call, and prints nothing on stdout", async () => {
    for (const args of [["--nope"], ["extra"], ["--json=yes"]]) {
      const result = await run(args);
      expect(result.exitCode, args.join(" ")).toBe(2);
      expect(result.stdout, args.join(" ")).toBeUndefined();
      expect(result.stderr, args.join(" ")).toContain("Usage: tellzm schedules [--json]");
    }
    expect(await runCli(prisma, ["schedules", "--nope"])).toMatchObject({ exitCode: 2 });
  });

  it("explains itself with --help", async () => {
    expect(await runCli(prisma, ["schedules", "--help"])).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("--json"),
    });
  });
});

describe("tellzm schedules: changes nothing", () => {
  it("leaves every key under the prefix byte for byte the same, whatever the answer", async () => {
    await registerSchedule(queue(), TICK);
    await registerSchedule(queue(), OTHER);
    const before = await dumpAll();
    expect(before.length).toBeGreaterThan(0);

    await run([]);
    await run(["--json"]);
    await run([], [TICK, { ...OTHER, key: "not-stored" }]);
    expect(await dumpAll()).toEqual(before);
  });
});

describe("tellzm schedules: a service that cannot be reached", () => {
  it("ends within 15 seconds with a message that names neither address nor password (Redis)", async () => {
    const started = Date.now();
    const result = await runSchedules(prisma, [], {
      schedules: [TICK],
      redisUrl: "redis://:not-a-real-password@127.0.0.1:1",
      prefix: PREFIX,
    });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(result).toEqual({ exitCode: 1, stderr: `${UNREACHABLE} (ECONNREFUSED)` });
    expect(result.stderr).not.toMatch(/127\.0\.0\.1|not-a-real-password|:1\b/);
  }, 20_000);

  it("says the same when the database cannot be reached", async () => {
    const unreachableDb = new PrismaClient({
      datasources: { db: { url: "postgresql://user:not-a-real-password@127.0.0.1:1/none?connect_timeout=2" } },
    });
    try {
      const started = Date.now();
      const result = await runSchedules(unreachableDb, [], deps([TICK]));
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(result).toEqual({ exitCode: 1, stderr: expect.stringMatching(/cannot be reached.* \([A-Za-z0-9]+\)$/) });
      expect(result.stderr).not.toMatch(/127\.0\.0\.1|not-a-real-password/);
    } finally {
      await unreachableDb.$disconnect();
    }
  }, 20_000);
});
