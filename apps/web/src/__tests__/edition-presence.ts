import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** True when `apps/web/src/cloud` is present (absent in the OSS working copy). */
export const HAS_CLOUD_TREE = existsSync(path.join(WEB_SRC, "cloud"));