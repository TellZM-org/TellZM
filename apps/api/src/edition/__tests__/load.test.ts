import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getLoadedEdition,
  loadEdition,
  resetLoadedEditionForTests,
} from "../load.js";
import { resetEditionForTests } from "../registry.js";
import { CORE_SCHEDULES } from "../../lib/schedules.js";

const API_SRC = path.resolve(import.meta.dirname, "../..");
const HAS_CLOUD = existsSync(path.join(API_SRC, "cloud"));
const HAS_EE = existsSync(path.join(API_SRC, "ee"));

const envBackup = {
  TELLZM_EDITION: process.env["TELLZM_EDITION"],
  TELLZM_REQUIRE_EDITION: process.env["TELLZM_REQUIRE_EDITION"],
};

function restoreEnv(): void {
  if (envBackup.TELLZM_EDITION === undefined) {
    delete process.env["TELLZM_EDITION"];
  } else {
    process.env["TELLZM_EDITION"] = envBackup.TELLZM_EDITION;
  }
  if (envBackup.TELLZM_REQUIRE_EDITION === undefined) {
    delete process.env["TELLZM_REQUIRE_EDITION"];
  } else {
    process.env["TELLZM_REQUIRE_EDITION"] = envBackup.TELLZM_REQUIRE_EDITION;
  }
}

afterEach(() => {
  restoreEnv();
  resetLoadedEditionForTests();
  resetEditionForTests();
});

describe("loadEdition", () => {
  it("is idempotent and loads present cloud/ee stubs", async () => {
    delete process.env["TELLZM_EDITION"];
    delete process.env["TELLZM_REQUIRE_EDITION"];
    const first = await loadEdition();
    const second = await loadEdition();
    expect(second).toBe(first);
    const names = first.modules.map((m) => m.name);
    if (HAS_CLOUD && HAS_EE) expect(names).toEqual(["ee", "cloud"]);
    else if (HAS_CLOUD) expect(names).toEqual(["cloud"]);
    else expect(names).toEqual(["community"]);
  });

  it("treats absent edition folders as normal when cloud is not required", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-load-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    try {
      const loaded = await loadEdition(editionDir);
      expect(loaded.modules.map((m) => m.name)).toEqual(["community"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stops the start when a present folder fails to import", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-bad-"));
    const editionDir = path.join(root, "edition");
    const cloudDir = path.join(root, "cloud");
    await mkdir(editionDir, { recursive: true });
    await mkdir(cloudDir, { recursive: true });
    await writeFile(
      path.join(cloudDir, "index.ts"),
      "throw new Error('intentional cloud boot failure');\n",
      "utf8",
    );
    try {
      const failure: unknown = await loadEdition(editionDir).catch((err: unknown) => err);
      expect(String(failure)).toMatch(/Failed to load edition module "cloud"/);
      expect(String((failure as Error).cause)).toMatch(/intentional cloud boot failure/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stops the start when a folder is present without its index file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-empty-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    await mkdir(path.join(root, "cloud"), { recursive: true });
    try {
      await expect(loadEdition(editionDir)).rejects.toThrow(/Failed to load edition module "cloud"/);
      expect(() => getLoadedEdition()).toThrow(/before loadEdition/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a port used before the edition is loaded throws instead of answering without limits", async () => {
    vi.resetModules();
    const registry = await import("../registry.js");
    expect(() => registry.getPort("entitlements")).toThrow(/before loadEdition/);
    const load = await import("../load.js");
    await load.loadEdition();
    expect(registry.getPort("entitlements").enforcementMode()).toMatch(/report|enforce/);
  });

  it("index.ts loads no worker before the edition", async () => {
    const source = await readFile(path.resolve(import.meta.dirname, "../../index.ts"), "utf8");
    expect(source).not.toMatch(/^import .*["']\.\/workers\//m);
    expect(source.indexOf("await loadEdition()")).toBeLessThan(source.indexOf('import("./workers/start.js")'));
  });

  it("a copy without the private folders has the built-in sign-in, without any setting", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-public-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    try {
      const loaded = await loadEdition(editionDir);
      expect(loaded.manifestEntries["POST /auth/sign-in"]).toBeDefined();
      expect(loaded.publicPaths).toContainEqual({ kind: "exact", method: "POST", path: "/auth/token" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("paid add-ons keep the built-in sign-in; only a module with its own sign-in removes it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-ee-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    await mkdir(path.join(root, "ee"), { recursive: true });
    await writeFile(path.join(root, "ee", "index.ts"), 'export default { name: "ee", ports: {} };\n', "utf8");
    try {
      const loaded = await loadEdition(editionDir);
      expect(loaded.modules.map((m) => m.name)).toEqual(["ee", "community"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    resetLoadedEditionForTests();
    const repoLoaded = await loadEdition();
    if (HAS_CLOUD) {
      expect(repoLoaded.manifestEntries["POST /auth/sign-in"]).toBeUndefined();
    } else {
      expect(repoLoaded.manifestEntries["POST /auth/sign-in"]).toBeDefined();
    }
  });

  it("requires cloud folder when TELLZM_REQUIRE_EDITION=cloud", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-req-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    process.env["TELLZM_REQUIRE_EDITION"] = "cloud";
    try {
      await expect(loadEdition(editionDir)).rejects.toThrow(/TELLZM_REQUIRE_EDITION=cloud/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("with TELLZM_EDITION=community has the built-in sign-in and no private module", async () => {
    process.env["TELLZM_EDITION"] = "community";
    const loaded = await loadEdition();
    expect(loaded.modules.map((m) => m.name)).toEqual(["community"]);
    expect(loaded.manifestEntries["POST /auth/sign-in"]).toBeDefined();
  });

  it("rejects TELLZM_EDITION=community with TELLZM_REQUIRE_EDITION=cloud", async () => {
    process.env["TELLZM_EDITION"] = "community";
    process.env["TELLZM_REQUIRE_EDITION"] = "cloud";
    await expect(loadEdition()).rejects.toThrow(/cannot be combined/);
  });

  it("rejects unknown edition env values", async () => {
    process.env["TELLZM_EDITION"] = "enterprise";
    await expect(loadEdition()).rejects.toThrow(/TELLZM_EDITION must be "community"/);
  });

  it("throws when two loaded modules fill the same port", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-dup-"));
    const editionDir = path.join(root, "edition");
    const eeDir = path.join(root, "ee");
    const cloudDir = path.join(root, "cloud");
    await mkdir(editionDir, { recursive: true });
    await mkdir(eeDir, { recursive: true });
    await mkdir(cloudDir, { recursive: true });
    const body = `const mod = {
  name: "__NAME__",
  ports: {
    companies: {
      companyLimit: () => null,
      createsCompanyForNewUser: () => true,
    },
  },
};
export default mod;
`;
    await writeFile(path.join(eeDir, "index.ts"), body.replace("__NAME__", "ee"), "utf8");
    await writeFile(path.join(cloudDir, "index.ts"), body.replace("__NAME__", "cloud"), "utf8");
    try {
      await expect(loadEdition(editionDir)).rejects.toThrow(/filled by both/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("the schedules of the repository's edition are the core list and those of its cloud module", async () => {
    delete process.env["TELLZM_EDITION"];
    delete process.env["TELLZM_REQUIRE_EDITION"];
    const loaded = await loadEdition();
    expect(loaded.schedules.slice(0, CORE_SCHEDULES.length)).toEqual([...CORE_SCHEDULES]);
    expect(loaded.schedules).toHaveLength(CORE_SCHEDULES.length + (HAS_CLOUD ? 2 : 0));
    if (HAS_CLOUD) {
      expect(loaded.schedules.map((schedule) => schedule.queue)).toEqual(
        expect.arrayContaining(["billing-maintenance", "demo-sandbox-prune"]),
      );
    }
  });

  it("a module's schedules follow the core list, in load order", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-sched-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    await mkdir(path.join(root, "ee"), { recursive: true });
    const queue = `edition-test-ee-${process.pid}`;
    await writeFile(
      path.join(root, "ee", "index.ts"),
      `export default { name: "ee", ports: {}, schedules: [{ queue: "${queue}", key: "tick", name: "tick", data: {}, timing: { every: 60000 }, options: {}, source: { kind: "built-in" } }] };\n`,
      "utf8",
    );
    try {
      const loaded = await loadEdition(editionDir);
      expect(loaded.schedules).toHaveLength(CORE_SCHEDULES.length + 1);
      expect(loaded.schedules[loaded.schedules.length - 1]).toMatchObject({ queue, key: "tick", name: "tick" });
      expect(loaded.modules.find((mod) => mod.name === "ee")?.schedules).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("throws when two loaded modules give the same schedule", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-sched-dup-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    await mkdir(path.join(root, "ee"), { recursive: true });
    await mkdir(path.join(root, "cloud"), { recursive: true });
    const queue = `edition-test-dup-${process.pid}`;
    const body = `export default { name: "__NAME__", ports: {}, schedules: [{ queue: "${queue}", key: "tick", name: "tick", data: {}, timing: { every: 60000 }, options: {}, source: { kind: "built-in" } }] };\n`;
    await writeFile(path.join(root, "ee", "index.ts"), body.replace("__NAME__", "ee"), "utf8");
    await writeFile(path.join(root, "cloud", "index.ts"), body.replace("__NAME__", "cloud"), "utf8");
    try {
      await expect(loadEdition(editionDir)).rejects.toThrow(/Duplicate schedule "tick" on queue .* from edition module "cloud"/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("throws when a module repeats a core schedule", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "axon-edition-sched-core-"));
    const editionDir = path.join(root, "edition");
    await mkdir(editionDir, { recursive: true });
    await mkdir(path.join(root, "ee"), { recursive: true });
    const core = CORE_SCHEDULES.find((schedule) => schedule.queue === "heartbeat");
    await writeFile(
      path.join(root, "ee", "index.ts"),
      `export default { name: "ee", ports: {}, schedules: [{ queue: "heartbeat", key: "${core?.key}", name: "heartbeat-tick", data: {}, timing: { every: 300000 }, options: {}, source: { kind: "built-in" } }] };\n`,
      "utf8",
    );
    try {
      await expect(loadEdition(editionDir)).rejects.toThrow(/Duplicate schedule .* on queue "heartbeat" from edition module "ee"/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not start edition workers under vitest", async () => {
    vi.stubEnv("VITEST", "true");
    const loaded = await loadEdition();
    await expect(loaded.startWorkers()).resolves.toBeUndefined();
    vi.unstubAllEnvs();
  });
});
