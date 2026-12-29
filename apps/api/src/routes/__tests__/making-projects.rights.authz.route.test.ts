/** Spec 088, group 7: a template or a copy makes a project only for somebody who may create projects. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { rightAlarm } from "../../lib/right-asked.js";
// First: the modules of the actions read each other, and this file starts the circle in the right place.
import "../../lib/workflow/actions/index.js";
import { projectCreateFromTemplate } from "../../lib/workflow/actions/project-from-template.js";
import { contextIn, eventFor, seedRunIn } from "../../lib/workflow/actions/__tests__/create-actions-fixtures.js";
import { getProcessTools } from "../../services/mcp/tools/process.tools.js";
import { getProjectsTools } from "../../services/mcp/tools/projects.tools.js";
import { stubToolContext } from "../../services/mcp/tool-registry.js";
import processTemplatesRoute from "../process-templates.route.js";
import templatesRoute from "../templates.route.js";
import { buildAuthzApp, grantCapability, seedTwoWorkspaces, setActingUser, teardownAuthzHarness, type TwoWorkspaceWorld } from "./authz-harness.js";

const REFUSED = "Your role does not include creating projects.";
let app: FastifyInstance;
let world: TwoWorkspaceWorld;
let workspaceId: string;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, templatesRoute, processTemplatesRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.a.workspace.id;
});

async function post(person: { id: string }, url: string, payload: object): Promise<string> {
  setActingUser(person);
  const res = await app.inject({ method: "POST", url, payload });
  const { error } = res.json<{ error?: { message: string } }>();
  return error ? `${res.statusCode} ${error.message}` : String(res.statusCode);
}
async function tool(person: { id: string }, name: string, args: Record<string, unknown>): Promise<string> {
  const found = [...getProjectsTools(), ...getProcessTools()].find((one) => one.name === name)!;
  const stub = stubToolContext();
  const ctx = { ...stub, prisma, purpose: "change", connection: { ...stub.connection, userId: person.id, workspaceId } } as const;
  return rightAlarm.run(`tool ${name}`, () => found.handler(args, ctx).then(() => "ok", (err: Error & { code?: string }) => `${err.code}: ${err.message}`));
}
const structure = { sections: [{ key: "plan", name: "Plan", sortOrder: 1, tasks: [{ key: "brief", title: "Brief", status: "todo", priority: "MEDIUM", sortOrder: 1 }] }] };
const template = () => prisma.template.create({ data: { workspaceId, name: "Launch", structure, variables: [] } });
const projects = () => prisma.project.count({ where: { workspaceId } });

describe("a project template", () => {
  it("is used by people who may create projects", async () => {
    const { id } = await template();
    const use = (person: { id: string }) => post(person, `/templates/${id}/instantiate`, { workspaceId });
    expect(await use(world.a.member)).toBe(`403 ${REFUSED}`);
    expect(await projects()).toBe(0);
    await grantCapability(workspaceId, world.a.member.id, "create_projects");
    expect(await use(world.a.member)).toBe("201");
    expect(await use(world.a.owner)).toBe("201");
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(2);
  });

  it("makes nothing in a workspace where one is a guest", async () => {
    await prisma.workspaceMember.create({ data: { workspaceId, userId: world.b.owner.id, role: "GUEST" } });
    const own = await prisma.template.create({ data: { workspaceId: world.b.workspace.id, name: "Mine", structure, variables: [] } });
    expect(await post(world.b.owner, `/templates/${own.id}/instantiate`, { workspaceId })).toBe(`403 ${REFUSED}`);
    expect(await projects()).toBe(0);
  });

  it("still makes the project of a workflow step that an admin approved", async () => {
    const { id: templateId } = await template();
    const run = await seedRunIn(workspaceId, world.a.member.id);
    const step = (approved: boolean) =>
      projectCreateFromTemplate.run(
        contextIn(run, workspaceId, world.a.member.id, { templateId, name: "Launch" }, {
          event: eventFor(workspaceId, world.a.member.id, { kind: "none", id: null }),
          ...(approved ? { approvedAuthority: { kind: "approved-workflow", approvalId: "a" } as const } : {}),
        }),
      );
    expect(await step(false)).toMatchObject({ status: "failed" });
    expect(await step(true)).toMatchObject({ status: "succeeded" });
    expect(await projects()).toBe(1);
  });
});

describe("a process", () => {
  it("is copied by people who may create projects, on the screen and by the assistant", async () => {
    const plan = await prisma.project.create({ data: { workspaceId, name: "Onboarding", slug: `onboarding-${workspaceId}` } });
    const team = await prisma.team.create({ data: { workspaceId, name: "Crew" } });
    const process = await prisma.processTemplate.create({ data: { workspaceId, projectId: plan.id, ownerTeamId: team.id, responsibleUserId: world.a.owner.id } });
    const { member } = world.a;
    expect(await post(member, `/process-templates/${process.id}/clone`, {})).toBe(`403 ${REFUSED}`);
    expect(await tool(member, "clone_process_template", { processTemplateId: process.id })).toBe(`FORBIDDEN: ${REFUSED}`);
    expect(await projects()).toBe(1);
    await grantCapability(workspaceId, member.id, "create_projects");
    expect(await post(member, `/process-templates/${process.id}/clone`, {})).toBe("201");
    expect(await tool(member, "clone_process_template", { processTemplateId: process.id })).toBe("ok");
    expect(await projects()).toBe(3);
  });
});

it("the assistant makes a project only for somebody who may", async () => {
  expect(await tool(world.a.member, "create_project", { name: "Garden" })).toBe(`FORBIDDEN: ${REFUSED}`);
  expect(await projects()).toBe(0);
  await grantCapability(workspaceId, world.a.member.id, "create_projects");
  expect(await tool(world.a.member, "create_project", { name: "Garden" })).toBe("ok");
});
