/** The choices of a form (spec 088): what a visitor of a public form gets, and choices of another workspace. */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import formsRoute from "../forms.route.js";
import { getFormTools } from "../../services/mcp/tools/form.tools.js";
import type { ToolContext } from "../../services/mcp/tools/types.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildAuthzApp([formsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

let w: ClosedProjectWorld;
let formId: string;
let foreign: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  const by = { workspaceId: w.workspaceId, createdById: w.olaf.id };
  formId = (await prisma.form.create({ data: { ...by, slug: "ask", name: "Ask", tableId: w.tableId, status: "published", publicEnabled: true, publicToken: `t-${w.workspaceId}`, fields: [], fieldMappings: [] } })).id;
  const elsewhere = await prisma.workspace.create({ data: { name: "Elsewhere", slug: `else-${w.workspaceId}`, companyId: w.company.id } });
  foreign = (await prisma.optionSource.create({ data: { workspaceId: elsewhere.id, createdById: w.olaf.id, name: "Prices", type: "static", options: [{ value: "secret", label: "Secret", active: true }] } })).id;
});

const source = async (data: { type: string; entityType?: string; options?: object[] }) =>
  (await prisma.optionSource.create({ data: { workspaceId: w.workspaceId, createdById: w.olaf.id, name: "Choices", ...data } })).id;
const field = (optionSourceId: string) => ({ key: "who", type: "select", label: "Who", required: false, optionSourceId });
const group = (optionSourceId: string) => ({ key: "rows", type: "table_group", label: "Rows", required: false, tableGroupConfig: { subFields: [{ ...field(optionSourceId) }] } });
const store = (fields: object[]) => prisma.form.update({ where: { id: formId }, data: { fields } });

async function publicOptions(optionSourceId: string): Promise<string[]> {
  await store([field(optionSourceId)]);
  setActingUser(null);
  const res = await app.inject({ method: "GET", url: `/forms/public/t-${w.workspaceId}` });
  expect(res.statusCode).toBe(200);
  return res.json().data.fields[0].options;
}

it("a visitor gets neither the members nor the tags of the workspace, a list made for the form they do", async () => {
  await prisma.tag.create({ data: { workspaceId: w.workspaceId, name: "Red", color: "#ff0000" } });
  expect(await publicOptions(await source({ type: "entity_list", entityType: "members" }))).toEqual([]);
  expect(await publicOptions(await source({ type: "entity_list", entityType: "tags" }))).toEqual([]);
  expect(await publicOptions(await source({ type: "static", options: [{ value: "tea", label: "Tea", active: true }] }))).toEqual(["tea"]);
});

it("a stored list of another workspace gives no choices", async () => {
  expect(await publicOptions(foreign) ?? []).toEqual([]);
});

it("warns when a form with the list of members is opened for visitors", async () => {
  const enable = async () => {
    setActingUser(w.olaf);
    const res = await app.inject({ method: "POST", url: `/forms/${formId}/public/enable`, payload: {} });
    expect(res.statusCode).toBe(200);
    return res.json().data.warnings;
  };
  await store([field(await source({ type: "static", options: [] }))]);
  expect(await enable()).toBeUndefined();
  await store([field(await source({ type: "entity_list", entityType: "members" }))]);
  expect(await enable()).toEqual(["The list of members is not shown to visitors. Use a list of your own."]);
});

it("a list of another workspace cannot be chosen, by no way of changing a form", async () => {
  setActingUser(w.olaf);
  const own = await source({ type: "static", options: [] });
  const call = async (method: "PATCH" | "POST", url: string, payload: object) => {
    const res = await app.inject({ method, url, payload });
    return res.statusCode < 300 ? "ok" : res.json().error;
  };
  const refused = { code: "VALIDATION", message: "Option source not found" };
  for (const [id, answer] of [[own, "ok"], [foreign, refused], ["invented", refused]] as const) {
    for (const fields of [[field(id)], [group(id)]]) {
      expect(await call("PATCH", `/forms/${formId}`, { fields })).toEqual(answer);
      await store([]);
      expect(await call("POST", `/workspaces/${w.workspaceId}/forms`, { name: "Next", fields })).toEqual(answer);
    }
  }

  await store([field(own), group(own)]);
  expect(await call("POST", `/forms/${formId}/fields`, { field: { ...field(foreign), key: "other" } })).toEqual(refused);
  expect(await call("PATCH", `/forms/${formId}/fields/who`, { optionSourceId: foreign })).toEqual(refused);
  const connection = { userId: w.olaf.id, workspaceId: w.workspaceId } as ToolContext["connection"];
  const tool = getFormTools().find((one) => one.name === "forms_add_table_group_subfield")!;
  const column = { form_id: formId, group_key: "rows", key: "other", type: "select", label: "Other", option_source_id: foreign };
  await expect(tool.handler(column, { prisma, connection } as ToolContext)).rejects.toThrow("Option source not found");
  expect(JSON.stringify((await prisma.form.findUniqueOrThrow({ where: { id: formId } })).fields)).not.toContain(foreign);
});

it("a form that names such a list since earlier can still be changed", async () => {
  await store([field(foreign)]);
  setActingUser(w.olaf);
  const res = await app.inject({ method: "PATCH", url: `/forms/${formId}`, payload: { fields: [{ ...field(foreign), label: "Whom" }] } });
  expect(res.statusCode).toBe(200);
});
