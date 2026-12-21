#!/usr/bin/env node
/**
 * The public edition must build without the private folders (spec 081, contracts/edition-ports.md):
 *  1. nothing outside src/cloud/ and src/ee/ names a file inside them;
 *  2. src/ee/ names nothing in src/cloud/;
 *  3. the core does not use the packages of the hosted service.
 * Usage: node scripts/check-edition-boundary.mjs [folder of the repository]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APPS = ["apps/api", "apps/web"];
const SKIPPED = new Set(["node_modules", "dist", ".next", "public", "test-results", "playwright-report"]);
const CLOUD_PACKAGE = /^(?:@clerk\/|@sentry\/nextjs(?:\/|$)|@?stripe(?:\/|$))/;

/** Core files that look for the private folder themselves and work without it. */
const LOOKS_FOR_ITSELF = new Set(["apps/web/next.config.js", "apps/web/security-headers.js"]);

/** "cloud", "ee" or "core", for a path from the root of the repository. */
function areaOf(file) {
  return /^apps\/(?:api|web)\/src\/(cloud|ee)(?:\/|$)/.exec(file)?.[1] ?? "core";
}

function sourceFiles(root, folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sourceFiles(root, file);
    return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) ? [file] : [];
  });
}

/** Everything a file imports: static, for side effects, re-exported, dynamic, required or mocked. */
function importsOf(text) {
  const names = ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName);
  const mocked = [...text.matchAll(/\bvi\.(?:mock|doMock|importActual|importMock)(?:<[^>]*>)?\(\s*["']([^"']+)["']/g)].map((match) => match[1]);
  return new Set([...names, ...mocked]);
}

/** @returns {string[]} one line for each broken rule */
export function checkBoundary(root) {
  // The public copy has neither the list nor the pages on it.
  const list = path.join(root, "scripts/oss/private-pages.txt");
  const privatePages = (fs.existsSync(list) ? fs.readFileSync(list, "utf8") : "")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
  const isPrivatePage = (file) => privatePages.some((page) => (page.endsWith("/") ? file.startsWith(page) : file === page));

  const problems = [];
  let core = 0;
  for (const file of APPS.flatMap((app) => sourceFiles(root, app))) {
    const area = areaOf(file);
    if (area === "cloud" || isPrivatePage(file)) continue;
    if (area === "core") core += 1;
    const isTest = /(?:^|\/)__tests__\/|\.test\.[jt]sx?$/.test(file);
    for (const name of importsOf(fs.readFileSync(path.join(root, file), "utf8"))) {
      if (name.startsWith(".")) {
        const target = areaOf(path.posix.join(path.posix.dirname(file), name));
        if (target === "core" || target === area || LOOKS_FOR_ITSELF.has(file)) continue;
        problems.push(`${file}: imports ${name}`);
      } else if (area === "core" && !isTest && CLOUD_PACKAGE.test(name)) {
        problems.push(`${file}: uses the package ${name}`);
      }
    }
  }
  if (core === 0) throw new Error(`No source files in ${root}`);
  return problems;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkBoundary(path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..")));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(`\n${problems.length} import(s) that the public edition cannot have. Go through src/edition/ (API) or @edition/* (web).`);
    process.exitCode = 1;
  } else {
    console.log("Edition boundary: OK");
  }
}
