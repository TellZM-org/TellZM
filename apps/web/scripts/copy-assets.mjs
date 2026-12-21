/**
 * Copy vendor assets that must be served from this app (spec 081 T079).
 */
import { statSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fontCandidates = [
  path.join(webRoot, "node_modules/@excalidraw/excalidraw/dist/prod/fonts"),
  path.join(webRoot, "../../node_modules/@excalidraw/excalidraw/dist/prod/fonts"),
];
const src = fontCandidates.find((candidate) => {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
});
if (!src) {
  throw new Error(
    "Excalidraw font directory not found — run npm install from the monorepo root",
  );
}
const dest = path.join(webRoot, "public/vendor/excalidraw/fonts");

await mkdir(path.dirname(dest), { recursive: true });
await cp(src, dest, { recursive: true, force: true });
console.log(`Copied Excalidraw fonts to ${path.relative(webRoot, dest)}`);