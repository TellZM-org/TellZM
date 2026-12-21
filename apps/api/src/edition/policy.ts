import type { PolicyPort } from "./ports.js";
import { getPort } from "./registry.js";

export type { PolicyCheckSsoInput } from "./ports.js";

/** Looked up at each call: the edition is chosen after this module is imported. */
export const effectiveSsoMode = (
  ...args: Parameters<PolicyPort["effectiveSsoMode"]>
): ReturnType<PolicyPort["effectiveSsoMode"]> => getPort("policy").effectiveSsoMode(...args);

export const ssoPolicyWritable = (): ReturnType<PolicyPort["ssoPolicyWritable"]> =>
  getPort("policy").ssoPolicyWritable();

export const checkSso = (
  ...args: Parameters<PolicyPort["checkSso"]>
): ReturnType<PolicyPort["checkSso"]> => getPort("policy").checkSso(...args);
