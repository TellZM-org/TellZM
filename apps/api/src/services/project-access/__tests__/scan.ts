import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** How often `pattern` stands in each source file of the API (tests left out), by path from `src`. */
export function countInSources(pattern: RegExp, skip: (file: string) => boolean = () => false): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(SRC, { recursive: true, encoding: "utf8" })) {
    const file = entry.split(path.sep).join("/");
    if (!file.endsWith(".ts") || file.includes("__tests__") || skip(file)) continue;
    const sites = readFileSync(path.join(SRC, file), "utf8").match(pattern);
    if (sites) found[file] = sites.length;
  }
  return found;
}

/**
 * What differs between the places found and a list of allowed ones, in words. The public copy is without the private
 * folders and without some scripts: there, an entry for a missing file is no difference.
 */
export function differences(found: Record<string, number>, allowed: Record<string, readonly [sites: number, ...how: string[]]>): string[] {
  const out: string[] = [];
  for (const [file, sites] of Object.entries(found)) {
    const entry = allowed[file];
    if (!entry) out.push(`${file}: ${sites} place(s), not in the list`);
    else if (entry[0] !== sites) out.push(`${file}: ${sites} place(s), the list says ${entry[0]}`);
  }
  for (const file of Object.keys(allowed)) {
    if (!(file in found) && (HAS_CLOUD_TREE || existsSync(path.join(SRC, file)))) out.push(`${file}: in the list, but nothing found`);
  }
  return out.sort();
}
