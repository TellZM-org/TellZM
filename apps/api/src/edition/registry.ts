import type { EditionPortName, EditionPorts } from "./ports.js";
import { communityPorts } from "./community/index.js";

export type PortSource = "community" | "ee" | "cloud";

const portOwners: Partial<Record<EditionPortName, PortSource>> = {};
let ports: EditionPorts = { ...communityPorts };

/**
 * False until loadEdition() has finished. The community ports have no plan limits, so a process
 * that forgets to load the edition must stop, not run as the community edition without a word.
 */
let ready = false;

export function markEditionReady(): void {
  ready = true;
}

function cloneCommunityDefaults(): EditionPorts {
  return {
    auth: { ...communityPorts.auth },
    companies: { ...communityPorts.companies },
    entitlements: { ...communityPorts.entitlements },
    policy: { ...communityPorts.policy },
    demo: { ...communityPorts.demo },
    site: { ...communityPorts.site },
    files: { ...communityPorts.files },
  };
}

function markCommunityOwners(): void {
  for (const key of Object.keys(communityPorts) as EditionPortName[]) {
    portOwners[key] = "community";
  }
}

/** Register community defaults at module load. */
setEditionPorts(communityPorts, "community");
markCommunityOwners();

export function setEditionPorts(partial: Partial<EditionPorts>, source: PortSource): void {
  for (const key of Object.keys(partial) as EditionPortName[]) {
    const value = partial[key];
    if (value === undefined) continue;

    const existingOwner = portOwners[key];
    if (
      existingOwner &&
      existingOwner !== source &&
      existingOwner !== "community" &&
      source !== "community"
    ) {
      throw new Error(
        `Edition port "${key}" is filled by both "${existingOwner}" and "${source}"`,
      );
    }

    ports = { ...ports, [key]: value } as EditionPorts;
    if (source !== "community") {
      portOwners[key] = source;
    }
  }
}

/** Read at call time — never cache the return value in importers. */
export function getPort<K extends EditionPortName>(name: K): EditionPorts[K] {
  if (!ready) {
    throw new Error(`Edition port "${name}" was used before loadEdition() finished; call it first in this process`);
  }
  return ports[name];
}

/** Test-only: the community ports, ready for use. */
export function resetEditionForTests(): void {
  ports = cloneCommunityDefaults();
  for (const key of Object.keys(portOwners) as EditionPortName[]) {
    delete portOwners[key];
  }
  markCommunityOwners();
  ready = true;
}
