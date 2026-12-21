import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  listShippedMigrationNames,
  migrateInstallation,
} from "../migrate-installation.service.js";

function requireDatabaseUrl(): string {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL must be set by global-setup");
  return url;
}

const baseDatabaseUrl = requireDatabaseUrl();

function adminDatabaseUrl(): string {
  const url = new URL(baseDatabaseUrl);
  url.pathname = "/postgres";
  return url.toString();
}

function databaseUrlFor(dbName: string): string {
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function uniqueDbName(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`.replace(/[^a-z0-9_]/gi, "_").slice(0, 58);
}

const admin = new PrismaClient({ datasources: { db: { url: adminDatabaseUrl() } } });

const TEMPLATE_DB = uniqueDbName("axon_migrate_tpl");

async function dropDatabase(name: string): Promise<void> {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

async function createDatabase(name: string, template?: string): Promise<void> {
  await dropDatabase(name);
  if (template) {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  } else {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  }
}

const created: string[] = [];

async function freshDb(template?: string): Promise<{ name: string; url: string }> {
  const name = uniqueDbName("axon_migrate");
  created.push(name);
  await createDatabase(name, template);
  return { name, url: databaseUrlFor(name) };
}

beforeAll(async () => {
  await createDatabase(TEMPLATE_DB);
  const tplUrl = databaseUrlFor(TEMPLATE_DB);
  const seeded = await migrateInstallation({ databaseUrl: tplUrl });
  expect(seeded.ok).toBe(true);
}, 120_000);

afterAll(async () => {
  for (const name of created) await dropDatabase(name);
  await dropDatabase(TEMPLATE_DB);
  await admin.$disconnect();
  // Several whole databases: more than the usual minute on a busy disk.
}, 120_000);

describe("migrateInstallation", () => {
  it("applies every migration to an empty database", async () => {
    const { url } = await freshDb();
    const shipped = listShippedMigrationNames().size;
    const result = await migrateInstallation({ databaseUrl: url });
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(shipped);
  }, 120_000);

  it("reports nothing to change on a second run", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const result = await migrateInstallation({ databaseUrl: url });
    expect(result).toEqual({
      ok: true,
      applied: 0,
      message: expect.stringMatching(/nothing to change/),
    });
  });

  it("lets a second run wait and succeed while the first holds the lock", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const lockHolder = new PrismaClient({ datasources: { db: { url } } });
    await lockHolder.$executeRaw`SELECT pg_advisory_lock(hashtext('tellzm:migrate-installation'))`;
    let sawWait = false;
    const say = (line: string) => {
      if (line.includes("Waiting")) sawWait = true;
    };
    const blocked = migrateInstallation({ databaseUrl: url, say });
    await new Promise((r) => setTimeout(r, 300));
    await lockHolder.$executeRaw`SELECT pg_advisory_unlock(hashtext('tellzm:migrate-installation'))`;
    await lockHolder.$disconnect();
    const result = await blocked;
    expect(result.ok).toBe(true);
    expect(sawWait).toBe(true);
  });

  it("refuses a newer database and names InstallationState.currentVersion", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    vi.stubEnv("TELLZM_VERSION", "1.2.0");
    const extra = "20991231235999_fake_future_migration";
    const client = new PrismaClient({ datasources: { db: { url } } });
    await client.$executeRaw`
      INSERT INTO "InstallationState" ("id", "firstVersion", "currentVersion", "encryptionCheck")
      VALUES (1, '1.4.0', '1.4.0', 'enc')
    `;
    await client.$executeRaw`
      INSERT INTO "_prisma_migrations" (
        id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count
      ) VALUES (
        gen_random_uuid()::text, 'x', NOW(), ${extra}, NULL, NULL, NOW(), 1
      )
    `;
    await client.$disconnect();

    const result = await migrateInstallation({ databaseUrl: url });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining("TellZM 1.4.0 and this is 1.2.0"),
    });
    const check = new PrismaClient({ datasources: { db: { url } } });
    const rows = await check.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM "_prisma_migrations" WHERE migration_name = ${extra}
    `;
    expect(rows).toHaveLength(1);
    await check.$disconnect();
    vi.unstubAllEnvs();
  });

  it("refuses a newer database when InstallationState is missing", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const extra = "20991231235999_fake_future_migration_no_state";
    const client = new PrismaClient({ datasources: { db: { url } } });
    await client.$executeRaw`
      INSERT INTO "_prisma_migrations" (
        id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count
      ) VALUES (
        gen_random_uuid()::text, 'x', NOW(), ${extra}, NULL, NULL, NOW(), 1
      )
    `;
    await client.$disconnect();
    const result = await migrateInstallation({ databaseUrl: url });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/newer TellZM/);
  });

  it("refuses a half-finished migration and names it", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const stuck = "20991231235999_stuck_migration";
    const client = new PrismaClient({ datasources: { db: { url } } });
    await client.$executeRaw`
      INSERT INTO "_prisma_migrations" (
        id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count
      ) VALUES (
        gen_random_uuid()::text, 'x', NULL, ${stuck}, NULL, NULL, NOW(), 0
      )
    `;
    await client.$disconnect();
    const result = await migrateInstallation({ databaseUrl: url });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining(stuck),
    });
    expect(result.message).toMatch(/restore\.sh/);
  });

  it("writes currentVersion after a successful run", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    vi.stubEnv("TELLZM_VERSION", "9.8.7-test");
    const client = new PrismaClient({ datasources: { db: { url } } });
    await client.$executeRaw`
      INSERT INTO "InstallationState" ("id", "firstVersion", "currentVersion", "encryptionCheck")
      VALUES (1, '0.1.0', '0.1.0', 'enc')
    `;
    await client.$disconnect();
    const result = await migrateInstallation({ databaseUrl: url });
    expect(result.ok).toBe(true);
    const check = new PrismaClient({ datasources: { db: { url } } });
    const row = await check.installationState.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.currentVersion).toBe("9.8.7-test");
    await check.$disconnect();
    vi.unstubAllEnvs();
  });

  it("gives up when the other one does not finish", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const holder = new PrismaClient({ datasources: { db: { url: `${url}${url.includes("?") ? "&" : "?"}connection_limit=1` } } });
    await holder.$executeRaw`SELECT pg_advisory_lock(hashtext('tellzm:migrate-installation'))`;
    const result = await migrateInstallation({ databaseUrl: url, lockWaitMs: 0, say: () => {} });
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/still running/) });
    await holder.$disconnect();
    expect(await migrateInstallation({ databaseUrl: url })).toMatchObject({ ok: true });
  });

  it("says to restore the backup when a step fails, and keeps saying it", async () => {
    const { url } = await freshDb(TEMPLATE_DB);
    const client = new PrismaClient({ datasources: { db: { url } } });
    // The newest step runs again and finds its tables already there.
    const newest = [...listShippedMigrationNames()].sort().at(-1)!;
    await client.$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${newest}`;
    await client.$disconnect();
    for (let run = 0; run < 2; run++) {
      const result = await migrateInstallation({ databaseUrl: url });
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining(newest) });
      expect(result.message).toMatch(/restore\.sh/);
    }
  });

  it("the command never shows the password of the database", async () => {
    const url = new URL(databaseUrlFor(TEMPLATE_DB));
    url.password = "wrong-secret-4711";
    const child = spawnSync(process.execPath, ["--import", "tsx", "src/cli/tellzm.ts", "migrate"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      encoding: "utf8",
    });
    expect(child.status).toBe(1);
    expect(child.stderr).not.toBe("");
    expect(`${child.stdout}${child.stderr}`).not.toContain("wrong-secret-4711");
  }, 60_000);
});
