/**
 * Spec 086 FR-015: a guest looks and changes nothing. In the project they are a member of, every request that changes the
 * project, a task or a part of one answers 403. (closed-project.authz.test.ts has the 404 of the closed ones.)
 *
 * The requests come from the manifest and `lib/project-content.ts`, so a new route is covered by itself.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import { projectContentOfRoute } from "../../lib/project-content.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { ask, buildWholeApp, keepRows, type KeptRows } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { requestsFor } from "./closed-project-examples.js";

// Read once, when the file storage is loaded.
vi.hoisted(() => {
  process.env["LOCAL_UPLOAD_DIR"] = `/tmp/tellzm-guest-changes-${process.pid}`;
});

let app: FastifyInstance;
let w: ExampleWorld;
let kept: KeptRows;
beforeAll(async () => {
  ({ app } = await buildWholeApp());
  w = await exampleWorld();
  kept = await keepRows();
});
afterAll(async () => {
  await kept.drop();
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(() => kept.restore());

/** How the caller sees a view themselves: it changes nothing for others. */
const OWN_SETTINGS = "PUT /views/:viewId/columns";

const changes = Object.keys(ACCESS_MANIFEST).filter(
  (route) => !route.startsWith("GET ") && route !== OWN_SETTINGS && ["open", "task"].includes(projectContentOfRoute(route)?.[0] ?? ""),
);

describe("a guest is refused, and nothing is changed", () => {
  it("there are requests to ask", () => expect(changes.length).toBeGreaterThan(40));

  it.each(changes)("%s", async (route) => {
    for (const request of requestsFor(route, w.a, w)) {
      const answer = await ask(app, w.gina, request);
      expect(answer.status, `${request.url} ${answer.body}`).toBe(403);
    }
    expect(await kept.changed(), "changed tables").toEqual([]);
  });
});
