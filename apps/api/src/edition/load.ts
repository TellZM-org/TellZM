import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import type { ManifestEntry } from "../lib/access-manifest.js";
import { CORE_SCHEDULES, type ScheduleDefinition } from "../lib/schedules.js";
import type { EditionModule, EditionModuleName, PublicPath } from "./ports.js";
import { markEditionReady, setEditionPorts } from "./registry.js";

export type LoadedEditionModule = {
  name: EditionModuleName;
  ports: EditionModule["ports"];
  manifest: Record<string, ManifestEntry>;
  publicPaths: PublicPath[];
  schedules: ScheduleDefinition[];
  registerPlugins?: EditionModule["registerPlugins"];
  registerRoutes?: EditionModule["registerRoutes"];
  startWorkers?: EditionModule["startWorkers"];
};

export type LoadedEdition = {
  modules: LoadedEditionModule[];
  manifestEntries: Record<string, ManifestEntry>;
  publicPaths: PublicPath[];
  /** The core schedules and those of every loaded module: one list, registered before any worker starts. */
  schedules: ScheduleDefinition[];
  startWorkers: () => Promise<void>;
};

const defaultEditionDir = path.dirname(fileURLToPath(import.meta.url));

let loaded: LoadedEdition | null = null;

function readEditionEnv(): { edition: string | undefined; requireEdition: string | undefined } {
  const edition = process.env["TELLZM_EDITION"]?.trim();
  const requireEdition = process.env["TELLZM_REQUIRE_EDITION"]?.trim();
  return { edition: edition || undefined, requireEdition: requireEdition || undefined };
}

function validateEditionEnv(): void {
  const { edition, requireEdition } = readEditionEnv();
  if (edition && edition !== "community") {
    throw new Error(`TELLZM_EDITION must be "community" when set; got "${edition}"`);
  }
  if (requireEdition && requireEdition !== "cloud") {
    throw new Error(`TELLZM_REQUIRE_EDITION must be "cloud" when set; got "${requireEdition}"`);
  }
  if (edition === "community" && requireEdition === "cloud") {
    throw new Error(
      "TELLZM_EDITION=community cannot be combined with TELLZM_REQUIRE_EDITION=cloud",
    );
  }
}

/** The folder decides, not its index file: a folder that is there but incomplete must stop the start. */
function moduleFolderExists(editionSrcDir: string, name: EditionModuleName): boolean {
  return existsSync(path.join(editionSrcDir, "..", name));
}

async function importEditionModule(
  editionSrcDir: string,
  name: EditionModuleName,
): Promise<EditionModule> {
  const specifier = pathToFileURL(path.join(editionSrcDir, "..", name, "index.js")).href;
  try {
    const mod = (await import(specifier)) as { default?: EditionModule };
    const loadedModule = mod.default;
    if (!loadedModule || loadedModule.name !== name) {
      throw new Error(`Edition module at ${name}/index must default-export { name: "${name}", ... }`);
    }
    return loadedModule;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const wrapped = new Error(`Failed to load edition module "${name}": ${message}`);
    if (err instanceof Error) {
      wrapped.cause = err;
    }
    throw wrapped;
  }
}

function mergeManifest(
  base: Record<string, ManifestEntry>,
  addition: Record<string, ManifestEntry>,
  source: string,
): Record<string, ManifestEntry> {
  const merged = { ...base };
  for (const [key, entry] of Object.entries(addition)) {
    if (key in merged) {
      throw new Error(`Duplicate access-manifest key "${key}" from edition module "${source}"`);
    }
    merged[key] = entry;
  }
  return merged;
}

function mergeSchedules(
  base: ScheduleDefinition[],
  addition: readonly ScheduleDefinition[],
  source: string,
): ScheduleDefinition[] {
  const merged = [...base];
  for (const schedule of addition) {
    if (merged.some((known) => known.queue === schedule.queue && known.key === schedule.key)) {
      throw new Error(`Duplicate schedule "${schedule.key}" on queue "${schedule.queue}" from edition module "${source}"`);
    }
    merged.push(schedule);
  }
  return merged;
}

function buildLoaded(modules: LoadedEditionModule[]): LoadedEdition {
  let manifestEntries: Record<string, ManifestEntry> = {};
  const publicPaths: PublicPath[] = [];
  let schedules: ScheduleDefinition[] = [...CORE_SCHEDULES];
  for (const mod of modules) {
    manifestEntries = mergeManifest(manifestEntries, mod.manifest, mod.name);
    publicPaths.push(...mod.publicPaths);
    schedules = mergeSchedules(schedules, mod.schedules, mod.name);
  }

  return {
    modules,
    manifestEntries,
    publicPaths,
    schedules,
    async startWorkers() {
      if (process.env["VITEST"] === "true" || process.env["VITEST"] === "1") return;
      for (const mod of modules) {
        if (mod.startWorkers) {
          await mod.startWorkers();
        }
      }
    },
  };
}

function toLoadedModule(mod: EditionModule): LoadedEditionModule {
  if (Object.keys(mod.ports).length > 0) {
    setEditionPorts(mod.ports, mod.name);
  }
  return {
    name: mod.name,
    ports: mod.ports,
    manifest: mod.manifest ?? {},
    publicPaths: mod.publicPaths ?? [],
    schedules: [...(mod.schedules ?? [])],
    registerPlugins: mod.registerPlugins,
    registerRoutes: mod.registerRoutes,
    startWorkers: mod.startWorkers,
  };
}

/** Registers edition plugins in load order (after core plugins, before routes). */
export async function registerEditionPlugins(app: FastifyInstance): Promise<void> {
  const { modules } = getLoadedEdition();
  for (const mod of modules) {
    if (mod.registerPlugins) {
      await mod.registerPlugins(app);
    }
  }
}

export async function loadEdition(editionSrcDir: string = defaultEditionDir): Promise<LoadedEdition> {
  if (loaded) return loaded;

  validateEditionEnv();
  const { edition, requireEdition } = readEditionEnv();
  const moduleNames: EditionModuleName[] = edition === "community" ? [] : ["ee", "cloud"];
  const modules: LoadedEditionModule[] = [];

  for (const name of moduleNames) {
    const present = moduleFolderExists(editionSrcDir, name);
    if (!present) {
      if (requireEdition === "cloud" && name === "cloud") {
        throw new Error(
          'TELLZM_REQUIRE_EDITION=cloud is set but apps/api/src/cloud/ is missing — cloud build cannot start without the private module.',
        );
      }
      continue;
    }
    const mod = await importEditionModule(editionSrcDir, name);
    modules.push(toLoadedModule(mod));
  }

  // Decided by the sign-in that is in use, not by a setting or a folder name: the published copy has
  // neither, and the paid add-ons keep the built-in sign-in.
  if (!modules.some((mod) => mod.ports.auth?.localAccounts === false)) {
    const { default: localAccounts } = await import("./community/local-accounts/index.js");
    modules.push(toLoadedModule(localAccounts));
  }

  loaded = buildLoaded(modules);
  markEditionReady();
  return loaded;
}

export function getLoadedEdition(): LoadedEdition {
  if (!loaded) {
    throw new Error("The edition was used before loadEdition() finished; call it first in this process");
  }
  return loaded;
}

/** Test-only: clear the idempotent load cache and reset module state. */
export function resetLoadedEditionForTests(): void {
  loaded = null;
}
