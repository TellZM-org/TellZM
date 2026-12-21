/**
 * Copy vendor assets that must be served from this app (spec 081 T079), each font with its licence.
 */
import { existsSync, statSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Version 1.05 has other terms than the rest. Excalidraw uses it only when it draws on a server; nobody can choose it. */
const NOT_SERVED = ["Liberation"];

/** @param {{ src: string, dest: string, licences: string }} folders */
export async function copyFonts({ src, dest, licences }) {
  const fonts = (await readdir(src)).filter((name) => !NOT_SERVED.includes(name)).sort();
  const without = fonts.filter((name) => !existsSync(path.join(licences, `${name}.txt`)));
  if (without.length > 0) {
    throw new Error(`No licence text in ${licences} for: ${without.join(", ")}. A font is not served without one.`);
  }
  // A font that is not served any more must not stay from an earlier build.
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  for (const name of fonts) {
    await cp(path.join(src, name), path.join(dest, name), { recursive: true });
    await copyFile(path.join(licences, `${name}.txt`), path.join(dest, name, "LICENSE.txt"));
  }
  return fonts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const src = [
    path.join(webRoot, "node_modules/@excalidraw/excalidraw/dist/prod/fonts"),
    path.join(webRoot, "../../node_modules/@excalidraw/excalidraw/dist/prod/fonts"),
  ].find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isDirectory());
  if (!src) {
    throw new Error("Excalidraw font directory not found — run npm install from the monorepo root");
  }
  const dest = path.join(webRoot, "public/vendor/excalidraw/fonts");
  const fonts = await copyFonts({ src, dest, licences: path.join(webRoot, "../../third-party/excalidraw-fonts") });
  console.log(`Copied ${fonts.length} Excalidraw fonts to ${path.relative(webRoot, dest)}`);
}
