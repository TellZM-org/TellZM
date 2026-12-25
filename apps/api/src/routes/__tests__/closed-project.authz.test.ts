/** Spec 086, FR-007 and FR-020: whatever a person cannot open answers like an id that nobody ever gave. */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { buildWholeApp, keepRows, type KeptRows } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { callsAs, failing, wrongRefusals, type CallsAs } from "./closed-project-refusals.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-closed-project-${process.pid}`;
});

const ASKS = new Set(["open", "task", "page"]);
const routes = Object.keys(ACCESS_MANIFEST).filter((route) => ASKS.has(projectContentOfRoute(route)?.[0] ?? ""));

let app: FastifyInstance;
let w: ExampleWorld;
let kept: KeptRows;
let calls: CallsAs;
let wrong: Map<string, string[]>;
beforeAll(async () => {
  ({ app } = await buildWholeApp());
  w = await exampleWorld();
  calls = callsAs({ app, w });
  kept = await keepRows();
  wrong = await wrongRefusals({ names: routes, w, kept, calls, refused: (_route, { status }) => status === 404 });
}, 120_000);
afterAll(async () => {
  await kept.drop();
  await app.close();
  await teardownAuthzHarness();
});
describe("closed and invented are the same 404, and nothing changes", () => {
  it.each(routes)("%s", (route) => {
    expect(wrong.get(route) ?? []).toEqual([]);
  });
});

describe("the examples are good: the owner gets an answer", () => {
  beforeEach(() => kept.restore());
  it.each(routes)("%s", async (route) => {
    expect(await failing(calls(route, "olaf", w.c), kept)).toEqual([]);
  });
});
