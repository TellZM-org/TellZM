import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import spacesRoute from "../spaces.route.js";
import { publishTaskChange } from "../../services/task-events.js";

// Spec 080 T036: the convert-to-task write publishes its task. The sinks run for real; the spy records the call.
vi.mock("../../services/task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(actual.publishTaskChange) };
});

/**
 * Cross-workspace access control on the Spaces REST routes.
 *
 * Audit probe, written to answer one question empirically: can a signed-in user
 * who is NOT a member of a workspace read or change that workspace's spaces by
 * id? Every case authenticates a real user (a member of their OWN workspace B)
 * and aims one route at workspace A's resources. For each route the attacker must
 * be refused (non-2xx), must not receive any of A's data, and A's data must be
 * untouched.
 *
 * The same-workspace controls at the bottom prove the guard does not over-reject:
 * a workspace OWNER and a plain workspace MEMBER keep their access.
 */

const SECRET = "TOP-SECRET";
/** Anything seeded for workspace "a" (the victim) — NOT the attacker's own data, which also carries SECRET. */
const LEAK_A = /TOP-SECRET-[A-Z]+-a(?![a-z0-9])/;

type Ws = {
  workspaceId: string;
  userId: string;
  spaceId: string;
  tableId: string;
  nameFieldId: string;
  entryId: string;
  entry2Id: string;
  contentTypeId: string;
  pinId: string;
  projectId: string;
  commentId: string;
  tagId: string;
  roleId: string;
  linkId: string;
  templateId: string;
};

const sfx = () => Math.random().toString(36).slice(2, 9);

async function seedWorkspace(label: string): Promise<Ws> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `${SECRET}-SPACE-${label}`, createdById: user.id, updatedAt: new Date() },
  });
  const name = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: name.id } });
  const space = await prisma.space.create({
    data: { workspaceId: ws.id, tableId: table.id, name: `${SECRET}-SPACE-${label}`, slug: `sp-${s}`, createdById: user.id },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: user.id, values: { [name.id]: `${SECRET}-ENTRY-${label}` } as Prisma.InputJsonValue },
  });
  const entry2 = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: user.id, values: { [name.id]: `${label}-second` } as Prisma.InputJsonValue },
  });
  const contentType = await prisma.spaceContentType.create({ data: { spaceId: space.id, name: `Bug ${label}` } });
  const pin = await prisma.spacePin.create({ data: { spaceId: space.id, entryId: entry.id, pinnedById: user.id, sortOrder: 0 } });
  const project = await prisma.project.create({
    data: { workspaceId: ws.id, name: `${SECRET}-PROJECT-${label}`, slug: `pr-${s}`, spaceId: space.id, updatedAt: new Date() },
  });
  const comment = await prisma.spaceComment.create({
    data: { entryId: entry.id, authorId: user.id, content: { type: "doc", content: [{ type: "text", text: `${SECRET}-COMMENT-${label}` }] } },
  });
  const tag = await prisma.spaceTag.create({ data: { spaceId: space.id, name: `${SECRET}-TAG-${label}` } });
  const role = await prisma.spaceRole.create({
    data: { spaceId: space.id, subjectType: "user", subjectId: user.id, role: "manager" },
  });
  const link = await prisma.spaceEntryLink.create({
    data: { entryId: entry.id, targetType: "task", targetId: "some-task" },
  });
  const template = await prisma.spaceTemplate.create({
    data: {
      workspaceId: ws.id,
      name: `${SECRET}-TEMPLATE-${label}`,
      config: { fields: [{ name: `${SECRET}-FIELD-${label}`, type: "text", config: {}, position: 0, isPrimary: true }] } as Prisma.InputJsonValue,
    },
  });
  return {
    workspaceId: ws.id, userId: user.id, spaceId: space.id, tableId: table.id, nameFieldId: name.id,
    entryId: entry.id, entry2Id: entry2.id, contentTypeId: contentType.id, pinId: pin.id, projectId: project.id,
    commentId: comment.id, tagId: tag.id, roleId: role.id, linkId: link.id, templateId: template.id,
  };
}

/** A second user who is a plain MEMBER (not owner) of the given workspace. */
async function addMember(workspaceId: string, label: string): Promise<string> {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `m_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true } });
  return user.id;
}

let actingUserId = "";

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(spacesRoute);
  await app.ready();
  return app;
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * One row per route. `a` is the VICTIM workspace, `b` is the attacker's own.
 * `tampered` reports whether the call changed A's data.
 */
type Case = {
  name: string;
  method: Method;
  url: (a: Ws, b: Ws) => string;
  body?: (a: Ws, b: Ws) => unknown;
  tampered?: (a: Ws, b: Ws) => Promise<boolean>;
};

const CASES: Case[] = [
  // ── spaces ───────────────────────────────────────────────────────────────
  { name: "list spaces of A", method: "GET", url: (a) => `/workspaces/${a.workspaceId}/spaces` },
  {
    name: "create space in A", method: "POST", url: (a) => `/workspaces/${a.workspaceId}/spaces`,
    body: () => ({ name: "planted by outsider" }),
    tampered: async (a) => (await prisma.space.count({ where: { workspaceId: a.workspaceId } })) !== 1,
  },
  { name: "get space", method: "GET", url: (a) => `/spaces/${a.spaceId}` },
  {
    name: "update space", method: "PATCH", url: (a) => `/spaces/${a.spaceId}`, body: () => ({ name: "defaced" }),
    tampered: async (a) => !(await prisma.space.findUniqueOrThrow({ where: { id: a.spaceId } })).name.includes(SECRET),
  },
  {
    name: "delete space", method: "DELETE", url: (a) => `/spaces/${a.spaceId}`,
    tampered: async (a) => (await prisma.space.findUniqueOrThrow({ where: { id: a.spaceId } })).deletedAt !== null,
  },
  // ── linked projects ──────────────────────────────────────────────────────
  { name: "list space projects", method: "GET", url: (a) => `/spaces/${a.spaceId}/projects` },
  {
    name: "link attacker's project into A's space", method: "POST", url: (a) => `/spaces/${a.spaceId}/projects`,
    body: (_a, b) => ({ projectId: b.projectId }),
    tampered: async (a, b) => (await prisma.project.findUniqueOrThrow({ where: { id: b.projectId } })).spaceId === a.spaceId,
  },
  {
    name: "unlink A's project from A's space", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/projects/${a.projectId}`,
    tampered: async (a) => (await prisma.project.findUniqueOrThrow({ where: { id: a.projectId } })).spaceId === null,
  },
  // ── entries ──────────────────────────────────────────────────────────────
  { name: "list entries", method: "GET", url: (a) => `/spaces/${a.spaceId}/entries` },
  {
    name: "create entry", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries`,
    body: (a) => ({ values: { [a.nameFieldId]: "planted" } }),
    tampered: async (a) => (await prisma.baseRecord.count({ where: { tableId: a.tableId } })) !== 2,
  },
  {
    name: "update entry", method: "PATCH", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}`,
    body: (a) => ({ values: { [a.nameFieldId]: "defaced" } }),
    tampered: async (a) => !JSON.stringify((await prisma.baseRecord.findUniqueOrThrow({ where: { id: a.entryId } })).values).includes(SECRET),
  },
  {
    name: "delete entry", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}`,
    tampered: async (a) => (await prisma.baseRecord.findUniqueOrThrow({ where: { id: a.entryId } })).deletedAt !== null,
  },
  // ── comments ─────────────────────────────────────────────────────────────
  { name: "list comments", method: "GET", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/comments` },
  {
    name: "add comment", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/comments`,
    body: () => ({ content: { type: "doc", content: [] } }),
    tampered: async (a) => (await prisma.spaceComment.count({ where: { entryId: a.entryId } })) !== 1,
  },
  {
    name: "edit comment", method: "PATCH", url: (a) => `/spaces/${a.spaceId}/comments/${a.commentId}`,
    body: () => ({ content: { type: "doc", content: [{ type: "text", text: "defaced" }] } }),
    tampered: async (a) => !JSON.stringify((await prisma.spaceComment.findUniqueOrThrow({ where: { id: a.commentId } })).content).includes(SECRET),
  },
  {
    name: "delete comment", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/comments/${a.commentId}`,
    tampered: async (a) => (await prisma.spaceComment.findUniqueOrThrow({ where: { id: a.commentId } })).deletedAt !== null,
  },
  // ── tags ─────────────────────────────────────────────────────────────────
  { name: "list tags", method: "GET", url: (a) => `/spaces/${a.spaceId}/tags` },
  {
    name: "create tag", method: "POST", url: (a) => `/spaces/${a.spaceId}/tags`, body: () => ({ name: "planted" }),
    tampered: async (a) => (await prisma.spaceTag.count({ where: { spaceId: a.spaceId } })) !== 1,
  },
  {
    name: "delete tag", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/tags/${a.tagId}`,
    tampered: async (a) => (await prisma.spaceTag.count({ where: { id: a.tagId } })) === 0,
  },
  {
    name: "tag an entry", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/tags/${a.tagId}`,
    tampered: async (a) => (await prisma.spaceEntryTag.count({ where: { entryId: a.entryId } })) > 0,
  },
  // ── roles (privilege escalation surface) ─────────────────────────────────
  { name: "list roles", method: "GET", url: (a) => `/spaces/${a.spaceId}/roles` },
  {
    name: "grant the attacker a manager role", method: "PUT", url: (a) => `/spaces/${a.spaceId}/roles`,
    body: (_a, b) => ({ subjectType: "user", subjectId: b.userId, role: "manager" }),
    tampered: async (a, b) => (await prisma.spaceRole.count({ where: { spaceId: a.spaceId, subjectId: b.userId } })) > 0,
  },
  {
    name: "delete a role", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/roles/${a.roleId}`,
    tampered: async (a) => (await prisma.spaceRole.count({ where: { id: a.roleId } })) === 0,
  },
  // ── content types ────────────────────────────────────────────────────────
  { name: "list content types", method: "GET", url: (a) => `/spaces/${a.spaceId}/content-types` },
  {
    name: "create content type", method: "POST", url: (a) => `/spaces/${a.spaceId}/content-types`, body: () => ({ name: "planted" }),
    tampered: async (a) => (await prisma.spaceContentType.count({ where: { spaceId: a.spaceId } })) !== 1,
  },
  {
    name: "update content type", method: "PATCH", url: (a) => `/space-content-types/${a.contentTypeId}`, body: () => ({ name: "defaced" }),
    tampered: async (a) => (await prisma.spaceContentType.findUniqueOrThrow({ where: { id: a.contentTypeId } })).name === "defaced",
  },
  {
    name: "delete content type", method: "DELETE", url: (a) => `/space-content-types/${a.contentTypeId}`,
    tampered: async (a) => (await prisma.spaceContentType.count({ where: { id: a.contentTypeId } })) === 0,
  },
  // ── templates ────────────────────────────────────────────────────────────
  { name: "list templates of A", method: "GET", url: (a) => `/workspaces/${a.workspaceId}/space-templates` },
  {
    name: "save A's space as a template (copy)", method: "POST", url: (a) => `/workspaces/${a.workspaceId}/space-templates`,
    body: (a) => ({ sourceSpaceId: a.spaceId, name: "stolen" }),
    tampered: async () => (await prisma.spaceTemplate.count({ where: { name: "stolen" } })) > 0,
  },
  // ── links ────────────────────────────────────────────────────────────────
  { name: "list links", method: "GET", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/links` },
  {
    name: "add link", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/links`,
    body: () => ({ targetType: "task", targetId: "planted" }),
    tampered: async (a) => (await prisma.spaceEntryLink.count({ where: { entryId: a.entryId } })) !== 1,
  },
  {
    name: "delete link", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/links/${a.linkId}`,
    tampered: async (a) => (await prisma.spaceEntryLink.count({ where: { id: a.linkId } })) === 0,
  },
  // ── reactions / votes / follows ──────────────────────────────────────────
  { name: "list reactions", method: "GET", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/reactions` },
  {
    name: "react", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/reactions`,
    body: () => ({ reactionType: "heart" }),
    tampered: async (a) => (await prisma.spaceReaction.count({ where: { entryId: a.entryId } })) > 0,
  },
  {
    name: "vote", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/vote`, body: () => ({ direction: "up" }),
    tampered: async (a) => (await prisma.spaceVote.count({ where: { entryId: a.entryId } })) > 0,
  },
  { name: "list follows", method: "GET", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/follow` },
  {
    name: "follow", method: "POST", url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/follow`,
    tampered: async (a) => (await prisma.spaceFollow.count({ where: { entryId: a.entryId } })) > 0,
  },
  // ── pins ─────────────────────────────────────────────────────────────────
  { name: "list pins", method: "GET", url: (a) => `/spaces/${a.spaceId}/pins` },
  {
    name: "pin an entry", method: "POST", url: (a) => `/spaces/${a.spaceId}/pins`, body: (a) => ({ entryId: a.entry2Id }),
    tampered: async (a) => (await prisma.spacePin.count({ where: { spaceId: a.spaceId } })) !== 1,
  },
  {
    name: "unpin", method: "DELETE", url: (a) => `/spaces/${a.spaceId}/pins/${a.pinId}`,
    tampered: async (a) => (await prisma.spacePin.count({ where: { id: a.pinId } })) === 0,
  },
  // ── activity / members / conversion ──────────────────────────────────────
  { name: "activity feed", method: "GET", url: (a) => `/spaces/${a.spaceId}/activity` },
  { name: "member list", method: "GET", url: (a) => `/spaces/${a.spaceId}/members` },
  {
    name: "convert entry to a task in A's project", method: "POST",
    url: (a) => `/spaces/${a.spaceId}/entries/${a.entryId}/convert-to-task`,
    body: (a) => ({ projectId: a.projectId }),
    tampered: async (a) => (await prisma.task.count({ where: { projectId: a.projectId } })) > 0,
  },

  // ── BYPASS: the attacker's OWN space paired with A's sub-resource id ─────────
  // A guard that only checks "can the caller reach :spaceId" passes every one of
  // these (the space is theirs) — only verifying the id against that space stops them.
  { name: "bypass: edit A's entry via my own space", method: "PATCH", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}`,
    body: (a) => ({ values: { [a.nameFieldId]: "defaced" } }),
    tampered: async (a) => !JSON.stringify((await prisma.baseRecord.findUniqueOrThrow({ where: { id: a.entryId } })).values).includes(SECRET) },
  { name: "bypass: delete A's entry via my own space", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}`,
    tampered: async (a) => (await prisma.baseRecord.findUniqueOrThrow({ where: { id: a.entryId } })).deletedAt !== null },
  { name: "bypass: read A's comments via my own space", method: "GET", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/comments` },
  { name: "bypass: comment on A's entry via my own space", method: "POST", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/comments`,
    body: () => ({ content: { type: "doc", content: [] } }),
    tampered: async (a) => (await prisma.spaceComment.count({ where: { entryId: a.entryId } })) !== 1 },
  { name: "bypass: delete A's comment via my own space", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/comments/${a.commentId}`,
    tampered: async (a) => (await prisma.spaceComment.findUniqueOrThrow({ where: { id: a.commentId } })).deletedAt !== null },
  { name: "bypass: delete A's tag via my own space", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/tags/${a.tagId}`,
    tampered: async (a) => (await prisma.spaceTag.count({ where: { id: a.tagId } })) === 0 },
  { name: "bypass: tag A's entry via my own space", method: "POST", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/tags/${a.tagId}`,
    tampered: async (a) => (await prisma.spaceEntryTag.count({ where: { entryId: a.entryId } })) > 0 },
  { name: "bypass: delete A's role via my own space (I manage mine)", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/roles/${a.roleId}`,
    tampered: async (a) => (await prisma.spaceRole.count({ where: { id: a.roleId } })) === 0 },
  { name: "bypass: unpin A's pin via my own space", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/pins/${a.pinId}`,
    tampered: async (a) => (await prisma.spacePin.count({ where: { id: a.pinId } })) === 0 },
  { name: "bypass: delete A's link via my own space", method: "DELETE", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/links/${a.linkId}`,
    tampered: async (a) => (await prisma.spaceEntryLink.count({ where: { id: a.linkId } })) === 0 },
  { name: "bypass: read A's links via my own space", method: "GET", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/links` },
  { name: "bypass: react to A's entry via my own space", method: "POST", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/reactions`,
    body: () => ({ reactionType: "heart" }),
    tampered: async (a) => (await prisma.spaceReaction.count({ where: { entryId: a.entryId } })) > 0 },
  { name: "bypass: vote on A's entry via my own space", method: "POST", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/vote`,
    body: () => ({ direction: "up" }),
    tampered: async (a) => (await prisma.spaceVote.count({ where: { entryId: a.entryId } })) > 0 },
  { name: "bypass: follow A's entry via my own space", method: "POST", url: (a, b) => `/spaces/${b.spaceId}/entries/${a.entryId}/follow`,
    tampered: async (a) => (await prisma.spaceFollow.count({ where: { entryId: a.entryId } })) > 0 },
  { name: "bypass: pin A's entry into my own space", method: "POST", url: (_a, b) => `/spaces/${b.spaceId}/pins`,
    body: (a) => ({ entryId: a.entryId }),
    tampered: async (_a, b) => (await prisma.spacePin.count({ where: { spaceId: b.spaceId } })) !== 1 },
  // ── BODY ids: the URL is entirely the attacker's own ─────────────────────────
  { name: "body: convert my entry into a task in A's project", method: "POST", url: (_a, b) => `/spaces/${b.spaceId}/entries/${b.entryId}/convert-to-task`,
    body: (a) => ({ projectId: a.projectId }),
    tampered: async (a) => (await prisma.task.count({ where: { projectId: a.projectId } })) > 0 },
  { name: "body: create my space from A's private template", method: "POST", url: (_a, b) => `/workspaces/${b.workspaceId}/spaces`,
    body: (a) => ({ name: "from-stolen-template", templateId: a.templateId }),
    tampered: async (_a, b) => (await prisma.space.count({ where: { workspaceId: b.workspaceId } })) !== 1 },
  { name: "body: save A's space as a template in my workspace", method: "POST", url: (_a, b) => `/workspaces/${b.workspaceId}/space-templates`,
    body: (a) => ({ sourceSpaceId: a.spaceId, name: "stolen-into-mine" }),
    tampered: async () => (await prisma.spaceTemplate.count({ where: { name: "stolen-into-mine" } })) > 0 },
];

async function fire(c: Case, a: Ws, b: Ws) {
  const app = await buildApp();
  try {
    const body = c.body?.(a, b);
    return await app.inject({
      method: c.method,
      url: c.url(a, b),
      ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
    });
  } finally {
    await app.close();
  }
}

describe("spaces REST — convert-to-task publishes the task (spec 080 T036)", () => {
  it("control: converting my own entry into my own project publishes one created task", async () => {
    const a = await seedWorkspace("a");
    actingUserId = a.userId;
    vi.mocked(publishTaskChange).mockClear();

    const app = await buildApp();
    try {
      const res = await app.inject({
        method: "POST",
        url: `/spaces/${a.spaceId}/entries/${a.entryId}/convert-to-task`,
        payload: { projectId: a.projectId },
      });
      expect(res.statusCode, res.body).toBe(201);
    } finally {
      await app.close();
    }

    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    expect(vi.mocked(publishTaskChange).mock.calls[0]?.[1].kind).toBe("created");
  });
});

describe("spaces REST — an outsider cannot reach another workspace's spaces", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s: refused, no leak, no change", async (_name, c) => {
    const a = await seedWorkspace("a");
    const b = await seedWorkspace("b");
    actingUserId = b.userId; // a member of B only — a stranger to A

    const res = await fire(c, a, b);

    // 1. Refused. 401/403/404 are all acceptable refusals; a 2xx is the hole.
    expect(res.statusCode, `${c.method} ${c.url(a, b)} → ${res.statusCode} ${res.body.slice(0, 160)}`).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    // 2. Nothing of A's came back.
    expect(res.body).not.toMatch(LEAK_A);
    // 3. Nothing of A's changed.
    if (c.tampered) expect(await c.tampered(a, b), "victim data was modified").toBe(false);
  });
});

describe("spaces REST — same-workspace access is not over-rejected", () => {
  it("an OWNER can read and update their own space", async () => {
    const a = await seedWorkspace("a");
    actingUserId = a.userId;
    const app = await buildApp();
    const get = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}` });
    const entries = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}/entries` });
    const patch = await app.inject({ method: "PATCH", url: `/spaces/${a.spaceId}`, payload: { description: "ok" } });
    await app.close();
    expect(get.statusCode).toBe(200);
    expect(entries.statusCode).toBe(200);
    expect(entries.body).toContain(SECRET);
    expect(patch.statusCode).toBe(200);
  });

  it("a plain workspace MEMBER can still read the space and its entries", async () => {
    const a = await seedWorkspace("a");
    actingUserId = await addMember(a.workspaceId, "member");
    const app = await buildApp();
    const get = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}` });
    const entries = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}/entries` });
    const list = await app.inject({ method: "GET", url: `/workspaces/${a.workspaceId}/spaces` });
    await app.close();
    expect(get.statusCode).toBe(200);
    expect(entries.statusCode).toBe(200);
    expect(list.statusCode).toBe(200);
  });
});

// ─── Membership states ───────────────────────────────────────────────────────
// "Reach" is: an ACTIVE member, or — only when there is NO membership row at all —
// someone holding an explicit space role (an external collaborator; prod has
// such people). A user whose membership was DEACTIVATED has been offboarded, and
// the role / creator rows that outlive that must not keep the door open.

async function userWithRole(a: Ws, label: string, membership: "deactivated" | "none", role: string) {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `x_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  if (membership === "deactivated") {
    await prisma.workspaceMember.create({ data: { workspaceId: a.workspaceId, userId: user.id, role: "MEMBER", isActive: false } });
  }
  await prisma.spaceRole.create({ data: { spaceId: a.spaceId, subjectType: "user", subjectId: user.id, role } });
  return user.id;
}

describe("spaces REST — membership states", () => {
  it("a DEACTIVATED member who still holds a space role is refused", async () => {
    const a = await seedWorkspace("a");
    actingUserId = await userWithRole(a, "exmember", "deactivated", "manager");
    const app = await buildApp();
    const get = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}` });
    const entries = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}/entries` });
    const del = await app.inject({ method: "DELETE", url: `/spaces/${a.spaceId}` });
    await app.close();
    expect(get.statusCode).toBeGreaterThanOrEqual(400);
    expect(entries.statusCode).toBeGreaterThanOrEqual(400);
    expect(entries.body).not.toMatch(LEAK_A);
    expect(del.statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.space.findUniqueOrThrow({ where: { id: a.spaceId } })).deletedAt).toBeNull();
  });

  it("a DEACTIVATED member who CREATED the space is refused", async () => {
    const a = await seedWorkspace("a");
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: a.workspaceId, userId: a.userId } },
      data: { isActive: false },
    });
    actingUserId = a.userId; // the creator, now offboarded
    const app = await buildApp();
    const get = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}` });
    await app.close();
    expect(get.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("an external collaborator (role, NO membership row) can still reach the space they were given", async () => {
    const a = await seedWorkspace("a");
    actingUserId = await userWithRole(a, "external", "none", "contributor");
    const app = await buildApp();
    const get = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}` });
    const entries = await app.inject({ method: "GET", url: `/spaces/${a.spaceId}/entries` });
    const list = await app.inject({ method: "GET", url: `/workspaces/${a.workspaceId}/spaces` });
    await app.close();
    expect(get.statusCode).toBe(200);
    expect(entries.statusCode).toBe(200);
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain(a.spaceId); // their spaces list still shows it
  });

  it("an external collaborator cannot create spaces in a workspace they never joined", async () => {
    const a = await seedWorkspace("a");
    actingUserId = await userWithRole(a, "external", "none", "contributor");
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: `/workspaces/${a.workspaceId}/spaces`, payload: { name: "intruder" } });
    await app.close();
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.space.count({ where: { workspaceId: a.workspaceId } })).toBe(1);
  });

  it("an external collaborator cannot read ANOTHER space of that workspace they hold no role on", async () => {
    const a = await seedWorkspace("a");
    actingUserId = await userWithRole(a, "external", "none", "contributor");
    // A second, unrelated space the collaborator was never given.
    const t2 = await prisma.baseTable.create({
      data: { workspaceId: a.workspaceId, name: "__space_other", createdById: a.userId, updatedAt: new Date() },
    });
    const other = await prisma.space.create({
      data: { workspaceId: a.workspaceId, tableId: t2.id, name: "Other", slug: `sp-${sfx()}`, createdById: a.userId },
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: `/spaces/${other.id}` });
    await app.close();
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });
});

// ─── Role grants must stay inside the workspace ──────────────────────────────

describe("spaces REST — PUT /roles", () => {
  it("refuses a TEAM that belongs to another workspace (its members would gain access)", async () => {
    const a = await seedWorkspace("a");
    const b = await seedWorkspace("b");
    const foreignTeam = await prisma.team.create({ data: { workspaceId: b.workspaceId, name: "B team" } });
    actingUserId = a.userId; // a manager of A's space
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT", url: `/spaces/${a.spaceId}/roles`,
      payload: { subjectType: "team", subjectId: foreignTeam.id, role: "viewer" },
    });
    await app.close();
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.spaceRole.count({ where: { spaceId: a.spaceId, subjectId: foreignTeam.id } })).toBe(0);
  });

  it("control: a team of the SAME workspace can still be granted a role", async () => {
    const a = await seedWorkspace("a");
    const team = await prisma.team.create({ data: { workspaceId: a.workspaceId, name: "A team" } });
    actingUserId = a.userId;
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT", url: `/spaces/${a.spaceId}/roles`,
      payload: { subjectType: "team", subjectId: team.id, role: "viewer" },
    });
    await app.close();
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
  });
});

// ─── The hook must know every route param ────────────────────────────────────

describe("spaces REST — tenancy hook coverage", () => {
  it("every :param in the plugin is one the hook verifies (or is explicitly vetted elsewhere)", async () => {
    const urls: string[] = [];
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorateRequest("user", null);
    app.addHook("onRoute", (route) => { urls.push(route.url); });
    await app.register(spacesRoute);
    await app.ready();
    await app.close();

    const params = new Set(urls.flatMap((u) => [...u.matchAll(/:(\w+)/g)].map((m) => m[1]!)));
    // Verified by the preHandler hook: spaceId, workspaceId, contentTypeId,
    // entryId, commentId, tagId, linkId, pinId, roleId.
    // Vetted by the handler/service that takes it: projectId (setProjectSpace).
    // A NEW param name here fails open — add it to the hook (and the audit table)
    // before adding it to this list.
    const KNOWN = new Set([
      "spaceId", "workspaceId", "contentTypeId", "entryId", "commentId",
      "tagId", "linkId", "pinId", "roleId", "projectId",
    ]);
    expect([...params].filter((p) => !KNOWN.has(p))).toEqual([]);
    expect(urls.length).toBeGreaterThan(40); // the hook really saw the routes
  });
});

describe("a new comment", () => {
  it("is announced to the workspace without what it says, because a space can be closed to a part of it", async () => {
    const a = await seedWorkspace("a");
    actingUserId = a.userId;
    const emitToWorkspace = vi.fn();
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("socketService", { emitToWorkspace } as never);
    app.decorateRequest("user", null);
    app.addHook("onRequest", async (request: FastifyRequest) => {
      request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
    });
    await app.register(spacesRoute);
    const url = `/spaces/${a.spaceId}/entries/${a.entryId}/comments`;

    expect((await app.inject({ method: "POST", url, payload: { content: { text: "between us" } } })).statusCode).toBe(201);
    expect(emitToWorkspace.mock.calls).toEqual([
      [a.workspaceId, "space:comment_added", { spaceId: a.spaceId, entryId: a.entryId }],
    ]);
    await app.close();
  });
});
