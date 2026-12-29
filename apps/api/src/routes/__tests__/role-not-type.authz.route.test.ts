/**
 * Spec 088, group 9: what the type ADMIN of a membership used to open is asked of the role. For every door: an admin
 * whose role has none of it is refused, somebody with exactly the right passes, an admin who was deactivated is refused.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS, type Capability } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import attachmentsRoute from "../attachments.route.js";
import baseTablesRoute from "../base-tables.route.js";
import baseViewSharesRoute from "../base-view-shares.route.js";
import baseViewsRoute from "../base-views.route.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import deletedItemsRoute from "../deleted-items.route.js";
import diagramsRoute from "../diagrams.route.js";
import exportsRoute from "../exports.route.js";
import fileSettingsRoute from "../file-settings.route.js";
import notificationChannelsRoute from "../notification-channels.route.js";
import permissionsRoute from "../permissions.route.js";
import teamsRoute from "../teams.route.js";
import templatesRoute from "../templates.route.js";
import viewsRoute from "../views.route.js";
import workflowsRoute from "../workflows.route.js";
import workspaceCaptchaRoute from "../workspace-captcha-settings.route.js";
import workspacesRoute from "../workspaces.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

let app: FastifyInstance;
let w: AccessWorld;
let ws: string;

beforeAll(async () => {
  app = await buildAuthzApp([
    permissionPlugin, attachmentsRoute, baseTablesRoute, baseViewSharesRoute, baseViewsRoute, dataTableApisRoute, deletedItemsRoute,
    diagramsRoute, exportsRoute, fileSettingsRoute, notificationChannelsRoute, permissionsRoute, teamsRoute, templatesRoute, viewsRoute,
    workflowsRoute, workspaceCaptchaRoute, workspacesRoute,
  ]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await accessWorld();
  ws = `/workspaces/${w.workspaceId}`;
});

let n = 0;
/** Somebody with a role that holds these rights and nothing else; "administrator" = the built-in role Admin. */
async function holder(type: "ADMIN" | "MEMBER", rights: Capability[] | "administrator", isActive = true): Promise<string> {
  const admin = rights === "administrator";
  const userId = await w.person("Holder", { type, isActive });
  n += 1;
  const name = admin ? BUILT_IN_ROLE_DEFAULTS.ADMIN.name : `Lead ${n}`;
  const capabilities = admin ? BUILT_IN_ROLE_DEFAULTS.ADMIN.capabilities : { view_projects: "workspace", ...Object.fromEntries(rights.map((right) => [right, "workspace"])) };
  const role =
    (await prisma.workspaceRole.findFirst({ where: { workspaceId: w.workspaceId, name } })) ??
    (await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name, isBuiltIn: admin, capabilities } }));
  await prisma.workspaceMember.updateMany({ where: { workspaceId: w.workspaceId, userId }, data: { roleId: role.id } });
  return userId;
}

type Call = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; payload?: object };
const table = async (deletedAt: Date | null = null) =>
  (await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: `T ${(n += 1)}`, createdById: w.owner, deletedAt } })).id;
const view = async () =>
  (await prisma.baseView.create({
    data: { workspaceId: w.workspaceId, sourceKind: "table", sourceId: await table(), name: "V", type: "grid", config: {}, privacy: "workspace", createdById: w.owner },
  })).id;
/** One in the bin was open to everybody: the bin brings back only what somebody can open. */
const board = async (deletedAt: Date | null = null) =>
  (await prisma.whiteboard.create({ data: { workspaceId: w.workspaceId, title: "B", scene: {}, ownerId: w.owner, deletedAt, ...(deletedAt && { perms: { create: { subjectType: "WORKSPACE", subjectId: w.workspaceId, level: "EDIT", grantedById: w.owner } } }) } })).id;
const team = async () => w.team([w.owner, await w.person("Mate")]);
/** A member without any right: whoever removes them needs no more than the right to manage members. */
async function memberRow(): Promise<string> {
  const userId = await w.person("Target");
  const { id: roleId } = await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name: `Nothing ${(n += 1)}`, capabilities: {} } });
  return (await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: w.workspaceId, userId } }, data: { roleId } })).id;
}
async function component(): Promise<string> {
  const template = () => prisma.template.create({ data: { workspaceId: w.workspaceId, name: "P", structure: {} } });
  const [parent, child] = [await template(), await template()];
  const row = await prisma.templateComponent.create({ data: { parentTemplateId: parent.id, childTemplateId: child.id, key: "k", label: "L", variableBindings: {} } });
  return `/templates/${parent.id}/components/${row.id}`;
}

const DOORS: [what: string, rights: Capability[] | "administrator", call: () => Promise<Call>][] = [
  ["read the notification rules", ["access_settings"], async () => ({ method: "GET", url: `${ws}/notification-rules` })],
  ["read the captcha settings", ["access_settings"], async () => ({ method: "GET", url: `${ws}/captcha-settings` })],
  ["change the workspace", ["access_settings"], async () => ({ method: "PATCH", url: ws, payload: { name: "New" } })],
  ["set the sections of new boards", ["access_settings"], async () => ({ method: "PUT", url: `${ws}/board-defaults`, payload: { sections: [{ name: "A", color: "#111111", order: 0 }] } })],
  ["read the settings of the file store", ["manage_integrations"], async () => ({ method: "GET", url: `${ws}/file-settings` })],
  ["see what everybody deleted", ["manage_deleted_items"], async () => ({ method: "GET", url: `${ws}/deleted-items` })],
  ["read the permissions", ["manage_members"], async () => ({ method: "GET", url: `${ws}/permissions` })],
  ["read the permissions of one person", ["manage_members"], async () => ({ method: "GET", url: `${ws}/permissions/effective/${w.owner}` })],
  ["read the log", ["view_audit_log"], async () => ({ method: "GET", url: `${ws}/permissions/audit` })],
  ["remove a member", ["manage_members"], async () => ({ method: "DELETE", url: `${ws}/members/${await memberRow()}` })],
  ["make a team", ["manage_teams"], async () => ({ method: "POST", url: `${ws}/teams`, payload: { name: `Team ${(n += 1)}` } })],
  ["rename a team", ["manage_teams"], async () => ({ method: "PATCH", url: `/teams/${await team()}`, payload: { name: "Other" } })],
  ["remove somebody from a team", ["manage_teams"], async () => ({ method: "DELETE", url: `/teams/${await team()}/members/${w.owner}` })],
  ["delete a team", ["manage_teams"], async () => ({ method: "DELETE", url: `/teams/${await team()}` })],
  ["pin a task to a team", ["manage_teams"], async () => ({ method: "POST", url: `/teams/${await team()}/pins`, payload: { taskId: await w.task(await w.project()) } })],
  ["delete a table", "administrator", async () => ({ method: "DELETE", url: `/base-tables/${await table()}` })],
  ["bring back a table", "administrator", async () => ({ method: "POST", url: `/base-tables/${await table(new Date())}/restore` })],
  ["delete a view of somebody else", "administrator", async () => ({ method: "DELETE", url: `/base-views/${await view()}` })],
  ["publish a view", "administrator", async () => ({ method: "POST", url: `/base-views/${await view()}/share`, payload: { acknowledged: true } })],
  ["list the interfaces of all tables", "administrator", async () => ({ method: "GET", url: `${ws}/data-table-apis` })],
  ["delete a board", "administrator", async () => ({ method: "DELETE", url: `/whiteboards/${await board()}` })],
  ["bring back a board", ["manage_deleted_items"], async () => ({ method: "POST", url: `/whiteboards/${await board(new Date())}/restore` })],
  ["read the approvals of workflows", "administrator", async () => ({ method: "GET", url: `${ws}/workflow-approvals` })],
  ["take a part out of a template", "administrator", async () => ({ method: "DELETE", url: await component() })],
  ["export the workspace", "administrator", async () => ({ method: "POST", url: `${ws}/export`, payload: {} })],
  ["delete a file of somebody else", "administrator", async () => {
    const file = await prisma.attachment.create({ data: { workspaceId: w.workspaceId, name: "f", url: "/uploads/f", mimeType: "text/plain", sizeBytes: 1, uploadedBy: w.owner } });
    return { method: "DELETE", url: `/attachments/${file.id}` };
  }],
];

async function fire(userId: string, door: () => Promise<Call>) {
  const { method, url, payload } = await door();
  setActingUser({ id: userId });
  return app.inject({ method, url, ...(payload ? { payload } : method === "POST" ? { payload: {} } : {}) });
}

describe("the role decides, not the type", () => {
  it.each(DOORS)("%s", async (_what, rights, door) => {
    const [withoutRight, gone, withRight] = [await holder("ADMIN", []), await holder("ADMIN", rights, false), await holder("MEMBER", rights)];
    const refused = await fire(withoutRight, door);
    expect([403, 404], refused.body).toContain(refused.statusCode);
    const left = await fire(gone, door);
    expect([403, 404], left.body).toContain(left.statusCode);
    const passed = await fire(withRight, door);
    expect(passed.statusCode, passed.body).toBeLessThan(300);
  });
});

it("an admin with a right taken away does not export the workspace; the owner does", async () => {
  const admin = await holder("ADMIN", "administrator");
  await prisma.workspaceRole.updateMany({ where: { workspaceId: w.workspaceId, isBuiltIn: true }, data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.ADMIN.capabilities, manage_reports: "none" } } });
  const exportIt = async (): Promise<Call> => ({ method: "POST", url: `${ws}/export`, payload: {} });
  expect((await fire(admin, exportIt)).statusCode).toBe(403);
  expect((await fire(w.owner, exportIt)).statusCode).toBe(200);
});

it("who looks after the bin brings back only what they may change; whoever deleted it always does", async () => {
  const keeper = await holder("MEMBER", ["manage_deleted_items"]);
  const both = await holder("MEMBER", ["manage_deleted_items", "manage_routines"]);
  const deleter = await holder("MEMBER", []);
  const routine = async (): Promise<Call> => {
    const { id } = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, name: "R", creatorId: w.owner, startDate: new Date(), frequency: "WEEKLY", deletedAt: new Date(), deletedById: deleter },
    });
    return { method: "POST", url: `/deleted-items/${id}/restore`, payload: { entityType: "Routine" } };
  };
  expect((await fire(keeper, routine)).statusCode).toBe(403);
  expect((await fire(both, routine)).statusCode).toBe(200);
  expect((await fire(deleter, routine)).statusCode).toBe(200);
});
