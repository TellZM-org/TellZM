import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { packageVersion } from "../lib/version.js";
import { findAccessLosses, type AccessLoss } from "./project-access-lists.service.js";

const LOCK_WAIT_MS = 10 * 60 * 1000;
const LOCK_POLL_MS = 500;

/** The same place in the repository and in the image. */
const SCHEMA = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../packages/db/prisma/schema.prisma");

export function listShippedMigrationNames(): Set<string> {
  const entries = readdirSync(join(dirname(SCHEMA), "migrations"), { withFileTypes: true });
  return new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
}

/** Raw SQL here and below: the database may have the structure of any version, or none. */
async function tableExists(db: PrismaClient, name: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ found: boolean }[]>`SELECT to_regclass(${`"${name}"`}) IS NOT NULL AS found`;
  return rows[0]?.found === true;
}

type History = { finished: string[]; halfway: string | null };

async function readHistory(db: PrismaClient): Promise<History> {
  if (!(await tableExists(db, "_prisma_migrations"))) return { finished: [], halfway: null };
  const rows = await db.$queryRaw<{ name: string; finished: boolean }[]>`
    SELECT migration_name AS name, finished_at IS NOT NULL AS finished
    FROM "_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY started_at
  `;
  return {
    finished: rows.filter((row) => row.finished).map((row) => row.name),
    halfway: rows.find((row) => !row.finished)?.name ?? null,
  };
}

async function readDatabaseVersion(db: PrismaClient): Promise<string | null> {
  if (!(await tableExists(db, "InstallationState"))) return null;
  const rows = await db.$queryRaw<{ version: string }[]>`SELECT "currentVersion" AS version FROM "InstallationState" WHERE id = 1`;
  return rows[0]?.version ?? null;
}

function newerMessage(databaseVersion: string | null): string {
  const version = packageVersion();
  return databaseVersion && databaseVersion !== version
    ? `This database belongs to TellZM ${databaseVersion} and this is ${version}. Set TELLZM_VERSION=${databaseVersion} in .env, or restore the backup you made with ${version}.`
    : `This database belongs to a newer TellZM than this one (${version}). Set TELLZM_VERSION in .env to the version you used last, or restore the backup you made with this version.`;
}

const halfwayMessage = (name: string) =>
  `An upgrade stopped halfway, in the step "${name}". TellZM cannot work with this database any more. Restore the backup you made before the upgrade, with the version it was made with: ./restore.sh <folder>`;

/** One upgrade at a time. The lock belongs to the connection and ends with it. */
async function waitForLock(db: PrismaClient, waitMs: number, say: (line: string) => void): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  for (let first = true; ; first = false) {
    const rows = await db.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(hashtext('tellzm:migrate-installation')) AS locked`;
    if (rows[0]?.locked) return true;
    if (first) say("Another upgrade of this database is running. Waiting for it to finish.");
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, LOCK_POLL_MS));
  }
}

/** The address of the database has a password in it, so it goes through the environment and not in an argument. */
function runPrismaDeploy(databaseUrl: string): Promise<boolean> {
  const prisma = createRequire(import.meta.url).resolve("prisma/build/index.js");
  return new Promise((done) => {
    const child = spawn(process.execPath, [prisma, "migrate", "deploy", "--schema", SCHEMA], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ["ignore", process.stderr, process.stderr],
    });
    child.on("error", () => done(false));
    child.on("close", (code) => done(code === 0));
  });
}

// ─── People who would lose projects (spec 086, research R11) ─────────────────

/** From this step on, the role setting "View Projects" decides which projects a person can open. */
const PROJECT_LIMITS_STEP = "20261224100000_086_view_projects";

/** Null when the step is not ahead: a new installation, or one that has the limits already. */
async function lossesAhead(db: PrismaClient, history: History): Promise<AccessLoss[] | null> {
  if (history.finished.length === 0 || history.finished.includes(PROJECT_LIMITS_STEP)) return null;
  return findAccessLosses(db);
}

/** Names come from people: one of them must not be able to break up the lines of the log. */
const oneLine = (text: string): string => text.replace(/\p{Cc}+/gu, " ").trim();

function describeLosses(losses: AccessLoss[]): string {
  const lines: string[] = [];
  let workspaceId = "";
  for (const loss of losses) {
    if (loss.workspaceId !== workspaceId) lines.push(`  Workspace "${oneLine(loss.workspaceName)}"`);
    workspaceId = loss.workspaceId;
    const who = loss.name ? `${oneLine(loss.name)} (${loss.email})` : loss.email;
    lines.push(`    ${who}, role ${oneLine(loss.roleName)}: keeps ${loss.keeps} of ${loss.projects} projects`);
  }
  return lines.join("\n");
}

const LIMITS_INTRO =
  'From this version on, the role setting "View Projects" decides which projects a person can open. Until now, everybody could open every project of a workspace.';

const limitsMessage = (losses: AccessLoss[]) => `${LIMITS_INTRO}
These people will lose projects:

${describeLosses(losses)}

The database was not changed. You can:
- keep their access: set TELLZM_VERSION in .env back to the version you used until now and start it. Give these people a role whose "View Projects" is "Workspace", or, unless their role says "None", add them to their projects. Then upgrade again.
- accept it: put PROJECT_LIMITS_CONFIRMED=true into .env and start this version again.`;

export type MigrateInstallationOptions = {
  databaseUrl: string;
  /** The owner has seen that people lose projects, and wants it (PROJECT_LIMITS_CONFIRMED). */
  projectLimitsConfirmed?: boolean;
  lockWaitMs?: number;
  say?: (line: string) => void;
};

export type MigrateInstallationResult = { ok: boolean; message: string; applied: number };

function connect(databaseUrl: string): PrismaClient {
  const url = new URL(databaseUrl);
  url.searchParams.set("connection_limit", "1");
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

/** `tellzm migrate --check`: the people who would lose projects. It reads, and does not wait for a running upgrade. */
export async function checkInstallation(databaseUrl: string): Promise<{ ok: boolean; message: string }> {
  const db = connect(databaseUrl);
  try {
    const history = await readHistory(db);
    const shipped = listShippedMigrationNames();
    if (history.finished.some((name) => !shipped.has(name))) {
      return { ok: false, message: newerMessage(await readDatabaseVersion(db)) };
    }
    if (history.halfway) return { ok: false, message: halfwayMessage(history.halfway) };
    const losses = await lossesAhead(db, history);
    if (losses === null) return { ok: true, message: "This upgrade does not change who can open which project." };
    if (losses.length === 0) return { ok: true, message: `${LIMITS_INTRO}\nNobody will lose a project.` };
    return { ok: true, message: `${LIMITS_INTRO}\nThese people will lose projects:\n\n${describeLosses(losses)}` };
  } finally {
    await db.$disconnect();
  }
}

/** Brings the database to the structure of this version (spec 081 T102, contracts/installation.md). */
export async function migrateInstallation(options: MigrateInstallationOptions): Promise<MigrateInstallationResult> {
  const refuse = (message: string): MigrateInstallationResult => ({ ok: false, message, applied: 0 });
  const say = options.say ?? ((line) => void process.stderr.write(`${line}\n`));

  const db = connect(options.databaseUrl);
  try {
    if (!(await waitForLock(db, options.lockWaitMs ?? LOCK_WAIT_MS, say))) {
      return refuse("The other upgrade is still running. Look at its log: docker compose logs migrate");
    }
    const before = await readHistory(db);
    const shipped = listShippedMigrationNames();
    if (before.finished.some((name) => !shipped.has(name))) return refuse(newerMessage(await readDatabaseVersion(db)));
    if (before.halfway) return refuse(halfwayMessage(before.halfway));
    const losses = (await lossesAhead(db, before)) ?? [];
    if (losses.length > 0) {
      if (options.projectLimitsConfirmed !== true) return refuse(limitsMessage(losses));
      say(`PROJECT_LIMITS_CONFIRMED is set. These people lose projects:\n\n${describeLosses(losses)}\n`);
    }

    const deployed = await runPrismaDeploy(options.databaseUrl);
    const after = await readHistory(db);
    if (after.halfway) return refuse(halfwayMessage(after.halfway));
    if (!deployed) return refuse("The database was not upgraded. The reason is in the lines above.");

    const version = packageVersion();
    if (await tableExists(db, "InstallationState")) {
      await db.$executeRaw`UPDATE "InstallationState" SET "currentVersion" = ${version} WHERE id = 1`;
    }
    const applied = after.finished.length - before.finished.length;
    const what = applied === 0 ? "nothing to change" : `${applied} ${applied === 1 ? "step" : "steps"} done`;
    return { ok: true, applied, message: `The database is ready for TellZM ${version}: ${what}.` };
  } finally {
    await db.$disconnect();
  }
}
