import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** True when this checkout includes the commercial `src/cloud` tree (absent in the OSS working copy). */
export const HAS_CLOUD_TREE = existsSync(path.join(API_SRC, "cloud"));
/** True when this checkout includes the `src/ee` add-on tree. */
export const HAS_EE_TREE = existsSync(path.join(API_SRC, "ee"));