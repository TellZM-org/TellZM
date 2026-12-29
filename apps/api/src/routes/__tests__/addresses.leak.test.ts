/**
 * Spec 088: beside a thing stand the name and picture of its people, never their address. Addresses come from the lists
 * of people, and only for those who may view the members. Calls every request and assistant tool that only reads, as the
 * owner, as a guest and as a member without "View Members", in a workspace where nobody else has a name: an answer that
 * falls back to the address shows here too.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { loadEdition } from "../../edition/load.js";
import { accessManifest } from "../../lib/access-manifest.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { ask, buildWholeApp, connectAssistant, TOOLS } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { callsOfTool, requestsFor } from "./closed-project-examples.js";

await loadEdition();

/** Lists of people and the lists that manage them: they show addresses to people who may view the members. */
const LISTS_OF_PEOPLE = [
  "GET /projects/:projectId/members",
  "GET /projects/:projectId/people",
  "GET /teams/:teamId",
  "GET /teams/:teamId/dashboard",
  "GET /workspaces/:workspaceId/members",
  "tool get_project",
  "tool get_team",
  "tool list_project_members",
  "tool list_workspace_members",
];

/** These ask for the right to the settings, and for a leading role in the company or the right in one of its workspaces. */
const VISITORS_OF_A_PORTAL = "GET /portals/:portalId/guests";
const MEMBERS_OF_THE_COMPANY = "GET /companies/:companyId/members";

const routes = Object.keys(accessManifest()).filter((route) => route.startsWith("GET ") || route === "POST /reports/:reportId/data");
const tools = TOOLS.filter((tool) => tool.requiredScope === null || tool.requiredScope?.endsWith(".read"));

let app: FastifyInstance;
let w: ExampleWorld;
beforeAll(async () => {
  ({ app } = await buildWholeApp());
});
beforeEach(async () => {
  w = await exampleWorld();
  for (const person of [w.olaf, w.lena, w.gina]) {
    for (const url of ["/my-workspace", "/my-gtd"]) await ask(app, person, { method: "GET", url });
  }
  await prisma.user.updateMany({ data: { name: null } });
  const rights = { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_members: "none" as const };
  await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: rights } });
}, 120_000);
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

/** The requests and tools whose answer to this person holds the address of somebody else. */
async function showsAddresses(person: { id: string; email: string }, connectionId: string): Promise<string[]> {
  const found = new Set<string>();
  const look = (name: string, body: string) => {
    if ((body.match(/[\w.+-]+@example\.test/g) ?? []).some((address) => address !== person.email)) found.add(name);
  };
  for (const route of routes) {
    for (const request of requestsFor(route, w.a, w, person)) look(route, (await ask(app, person, request)).body);
  }
  const assistant = await connectAssistant(person, w.workspaceId, connectionId);
  for (const tool of tools) {
    for (const args of callsOfTool(tool, w.a, w, person)) look(`tool ${tool.name}`, (await assistant.call(tool.name, args)).text);
  }
  await assistant.close();
  return [...found].sort();
}

it("a guest reads no address but their own", async () => {
  expect(await showsAddresses(w.gina, w.connections.gina)).toEqual([]);
}, 120_000);

it("nor does somebody without the right to view the members", async () => {
  expect(await showsAddresses(w.lena, w.connections.lena)).toEqual([VISITORS_OF_A_PORTAL]);
}, 120_000);

it("the owner reads them in the lists of people, and nowhere else", async () => {
  expect(await showsAddresses(w.olaf, w.connections.olaf)).toEqual([...LISTS_OF_PEOPLE, MEMBERS_OF_THE_COMPANY, VISITORS_OF_A_PORTAL].sort());
}, 120_000);
