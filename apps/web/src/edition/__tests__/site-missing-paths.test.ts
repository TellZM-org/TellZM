import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence";
import { pathMissingInThisEdition } from "../site";

it.skipIf(!HAS_CLOUD_TREE)("no page of the company's website is mistaken for a workspace", () => {
  const folders = readdirSync("app/(cloud)", { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name);
  expect(folders).toContain("pricing");
  expect(folders.filter((name) => !pathMissingInThisEdition(`/${name}/x`))).toEqual([]);
});

it.each(["/", "/docs", "/sign-in", "/setup", "/acme/projects", "/acme/contact"])("%s is served", (path) => {
  expect(pathMissingInThisEdition(path)).toBe(false);
});
