import type { CapabilityScope } from "@axon/shared-types";

// Why a control is off, in the words the server uses when it refuses the same (spec 088).

export const NO_NEW_PROJECTS = "Your role does not include creating projects.";
export const NO_NEW_RUNS = "Your role does not include starting processes.";

/** Drafts of processes that are being started: the server shows them to people who start processes. */
export const NO_DRAFTS = "Your role does not include starting processes, so it shows no drafts.";

export const NO_INTEGRATIONS = "Your role does not include managing integrations.";
/** The words of the server for somebody without the contributor role in the space (space-permissions.service.ts). */
export const NO_CONTRIBUTOR = "You need the contributor role in this space to do this";

/** For things that "own" and "team" reach: whose the person may change. */
export function outOfReach(scope: CapabilityScope, things: string): string {
  if (scope === "own") return `Your role allows this only for your own ${things}.`;
  if (scope === "team") return `Your role allows this only for ${things} of your team.`;
  return `Your role does not include this for ${things}.`;
}
