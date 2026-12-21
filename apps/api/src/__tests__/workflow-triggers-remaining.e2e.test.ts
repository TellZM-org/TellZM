/**
 * Spec 080, T115 and T116: the end-to-end cases for the task and other triggers that the publishers
 * wired in those tasks. Companion to workflow-triggers.e2e.test.ts, which keeps its own PENDING list.
 *
 * Each case makes a real change through the path under test (a route, or the engine), then checks what the
 * workflow engine did: a matching rule runs once, and a rule whose filter does not match runs nothing. The
 * mechanics are the release-gate suite's (workflow-triggers.harness.ts): the publisher's queue is captured in
 * memory, and `runCaptured()` runs the jobs through the real runner.
 *
 * Covered: comment.added, tag.added, task.field_changed, project.created, page.published, page.updated,
 * form_process.node_entered, form_process.node_completed, member.joined.
 */
import { describe, it, beforeEach, afterEach, afterAll, vi, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "./setup.js";
import { seedProcessFixture, type ProcessSeedResult } from "./fixtures/process-template.js";
import { triggerInstance, submitStep } from "../services/form-process/engine.service.js";
import { acceptInvite, pendingWorkspaceJoins } from "../services/invite.service.js";
import { inviteWorkspaceMember, reactivateWorkspaceMember } from "../services/workspace.service.js";
import tasksRoute from "../routes/tasks.route.js";
import tagsRoute from "../routes/tags.route.js";
import customFieldsRoute from "../routes/custom-fields.route.js";
import projectsRoute from "../routes/projects.route.js";
import publishingRoute from "../routes/publishing.route.js";
import pagesRoute from "../routes/pages.route.js";
import permissionPlugin from "../plugins/permission.plugin.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "../routes/__tests__/authz-harness.js";
import {
  buildFixture,
  expectNoRun,
  expectRunOnce,
  installRecorder,
  makeTask,
  resetCapture,
  runCaptured,
  seedRule,
  uniq,
  uninstallRecorder,
  type Fixture,
} from "./workflow-triggers.harness.js";

// The publisher's `workflow-rules` queue is captured in memory (see the capture module).
vi.mock("../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/queues.js")>();
  const { captureQueue } = await import("./workflow-triggers.capture.js");
  return { ...actual, workflowRulesQueue: captureQueue };
});

// Every publish registers its promise, so `settle()` can await the background ones exactly.
vi.mock("../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/workflow/events.js")>();
  const { trackPublish } = await import("./workflow-triggers.capture.js");
  return {
    ...actual,
    publishWorkflowEvents: (...args: Parameters<typeof actual.publishWorkflowEvents>) =>
      trackPublish(actual.publishWorkflowEvents(...args)),
  };
});

let app: FastifyInstance;
let fx: Fixture;

beforeEach(async () => {
  await resetCapture();
  fx = await buildFixture();
  installRecorder();
  app = await buildAuthzApp([permissionPlugin, tasksRoute, tagsRoute, customFieldsRoute, projectsRoute, publishingRoute, pagesRoute]);
  setActingUser({ id: fx.ownerId });
});

afterEach(async () => {
  uninstallRecorder();
  await app.close();
});

afterAll(async () => {
  await teardownAuthzHarness();
});

// ─── Helpers ────────────────────────────────────────────────────────────────

/** A REST call as the owner. Fails the case on a non-2xx answer. */
async function call(method: "POST" | "PATCH", url: string, payload: object): Promise<void> {
  const res = await app.inject({ method, url, payload });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
}

/** A comment body that mentions one person (a Tiptap-style document, as the task comment route takes it). */
function mentionDoc(userId: string): Record<string, unknown> {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: userId, label: "Member" } }] }],
  };
}

/** A plain comment body with no mention. */
const plainDoc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Looks good" }] }] };

/** A page of the fixture workspace, owned by the owner. */
async function seedPage(): Promise<string> {
  const page = await prisma.page.create({
    data: { workspaceId: fx.workspaceId, ownerId: fx.ownerId, title: uniq("Page") },
  });
  return page.id;
}

// ─── comment.added (T115) ───────────────────────────────────────────────────

describe("comment.added", () => {
  it("a comment that mentions the chosen person fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "comment.added", config: { mentionsUserId: fx.memberId } },
    });
    await call("POST", `/tasks/${task.id}/comments`, { body: mentionDoc(fx.memberId) });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a comment without that mention does not fire the rule", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "comment.added", config: { mentionsUserId: fx.memberId } },
    });
    await call("POST", `/tasks/${task.id}/comments`, { body: plainDoc });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── tag.added (T115) ───────────────────────────────────────────────────────

describe("tag.added", () => {
  it("adding the chosen tag to a task fires one run", async () => {
    const task = await makeTask(fx);
    const tag = await prisma.tag.create({ data: { workspaceId: fx.workspaceId, name: uniq("tag"), color: "#7C6FF7" } });
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "tag.added", config: { tagId: tag.id } } });
    await call("POST", `/tasks/${task.id}/tags/${tag.id}`, {});
    await expectRunOnce(rule, await runCaptured());
  });

  it("adding another tag does not fire the rule", async () => {
    const task = await makeTask(fx);
    const mine = await prisma.tag.create({ data: { workspaceId: fx.workspaceId, name: uniq("tag"), color: "#7C6FF7" } });
    const other = await prisma.tag.create({ data: { workspaceId: fx.workspaceId, name: uniq("tag"), color: "#60A5FA" } });
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "tag.added", config: { tagId: mine.id } } });
    await call("POST", `/tasks/${task.id}/tags/${other.id}`, {});
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── task.field_changed (T115) ──────────────────────────────────────────────

describe("task.field_changed", () => {
  it("setting the chosen custom field's value fires one run", async () => {
    const task = await makeTask(fx);
    const field = await prisma.customField.create({
      data: { projectId: fx.alpha, name: uniq("Estimate"), type: "NUMBER" },
    });
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "task.field_changed", config: { fieldId: field.id } },
    });
    await call("PATCH", `/tasks/${task.id}/custom-fields/${field.id}`, { value: 5 });
    await expectRunOnce(rule, await runCaptured());
  });

  it("setting another custom field's value does not fire the rule", async () => {
    const task = await makeTask(fx);
    const mine = await prisma.customField.create({ data: { projectId: fx.alpha, name: uniq("Estimate"), type: "NUMBER" } });
    const other = await prisma.customField.create({ data: { projectId: fx.alpha, name: uniq("Owner"), type: "TEXT" } });
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "task.field_changed", config: { fieldId: mine.id } } });
    await call("PATCH", `/tasks/${task.id}/custom-fields/${other.id}`, { value: "Sara" });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── member.joined (T116) ───────────────────────────────────────────────────

describe("member.joined", () => {
  /** An existing person, not yet a member of the fixture workspace, and their email. */
  async function makeJoiner(): Promise<{ id: string; email: string }> {
    const email = `${uniq("joiner")}@example.com`;
    const user = await prisma.user.create({ data: { clerkId: uniq("clerk"), email, name: "Joiner" } });
    return { id: user.id, email };
  }

  it("accepting a workspace invite fires one run", async () => {
    const joiner = await makeJoiner();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "member.joined", config: {} } });
    const issued = await inviteWorkspaceMember(prisma, fx.workspaceId, { email: joiner.email, role: "MEMBER" }, fx.ownerId);
    if (!("data" in issued)) throw new Error(`invite refused: ${JSON.stringify(issued)}`);
    const accepted = await acceptInvite(prisma, issued.data.token, { id: joiner.id, email: joiner.email });
    expect("ok" in accepted && accepted.ok).toBe(true);
    await expectRunOnce(rule, await runCaptured());
  });

  it("an invite issued but not accepted does not fire the rule", async () => {
    const joiner = await makeJoiner();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "member.joined", config: {} } });
    const issued = await inviteWorkspaceMember(prisma, fx.workspaceId, { email: joiner.email, role: "MEMBER" }, fx.ownerId);
    expect("data" in issued).toBe(true);
    await expectNoRun(rule, await runCaptured());
  });

  it("a sign-up that accepts a pending invite reads it as a join", async () => {
    const joiner = await makeJoiner();
    const issued = await inviteWorkspaceMember(prisma, fx.workspaceId, { email: joiner.email, role: "MEMBER" }, fx.ownerId);
    if (!("data" in issued)) throw new Error(`invite refused: ${JSON.stringify(issued)}`);
    const joins = await pendingWorkspaceJoins(prisma, joiner.id);
    expect(joins).toEqual([
      { memberId: expect.any(String), workspaceId: fx.workspaceId, userId: joiner.id, actorId: joiner.id },
    ]);
  });

  it("reactivating a deactivated member fires one run (M7)", async () => {
    const person = await makeJoiner();
    const member = await prisma.workspaceMember.create({
      data: {
        workspaceId: fx.workspaceId,
        userId: person.id,
        role: "MEMBER",
        isActive: false,
        deactivatedAt: new Date(),
      },
    });
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "member.joined", config: {} } });
    const result = await reactivateWorkspaceMember(prisma, fx.workspaceId, member.id, fx.ownerId);
    expect("data" in result && result.data.ok).toBe(true);
    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── project.created (T116) ─────────────────────────────────────────────────

describe("project.created", () => {
  it("POST /workspaces/:workspaceId/projects fires one run for a workspace rule", async () => {
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "project.created", config: {} } });
    await call("POST", `/workspaces/${fx.workspaceId}/projects`, { name: uniq("Gamma") });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a project created while the rule is scoped to another project does not fire it", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "project.created", config: {} } });
    await call("POST", `/workspaces/${fx.workspaceId}/projects`, { name: uniq("Delta") });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── page.published (T116) ──────────────────────────────────────────────────

describe("page.published", () => {
  it("publishing the chosen page fires one run", async () => {
    const pageId = await seedPage();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "page.published", config: { pageId } } });
    await call("POST", `/workspaces/${fx.workspaceId}/publish`, { pageId, slug: uniq("pub").toLowerCase() });
    await expectRunOnce(rule, await runCaptured());
  });

  it("publishing another page does not fire the rule", async () => {
    const mine = await seedPage();
    const other = await seedPage();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "page.published", config: { pageId: mine } } });
    await call("POST", `/workspaces/${fx.workspaceId}/publish`, { pageId: other, slug: uniq("pub").toLowerCase() });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── page.updated (T116) ────────────────────────────────────────────────────

describe("page.updated", () => {
  it("a write to the chosen page fires one run", async () => {
    const pageId = await seedPage();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "page.updated", config: { pageId } } });
    await call("PATCH", `/pages/${pageId}`, { title: "Renamed" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a write to another page does not fire the rule", async () => {
    const mine = await seedPage();
    const other = await seedPage();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "page.updated", config: { pageId: mine } } });
    await call("PATCH", `/pages/${other}`, { title: "Renamed elsewhere" });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── form_process.node_entered and node_completed (T116) ────────────────────

/** Trigger form values, every required field non-null (as the process-calendar suite uses them). */
function triggerValues(): Record<string, unknown> {
  return {
    activity_name: "Holiday Promo",
    department_owner: "ecommerce_lead",
    account: "B2C",
    request_date: "2026-04-26",
    activity_objective: "Drive seasonal traffic",
    channel: "WhatsApp",
    activity_type: "Promo",
    communication_type: "Broadcast",
    template_category: "Seasonal",
    trigger: "manual",
    target_outcomes: "10% lift",
    start_date: "2026-05-01",
    end_date: "2026-05-15",
  };
}

/** The engine's result, or the error it reported: a failed step fails the case with its reason. */
async function unwrap<T>(p: Promise<{ data?: T; error?: string; message?: string }>): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`engine error: ${r.error} - ${r.message}`);
  if (!r.data) throw new Error("engine returned no data");
  return r.data;
}

/** The sample fixture's workspace and owner, as a Fixture for seedRule (the rest of the fixture is unused here). */
function processFixture(seeded: ProcessSeedResult, base: Fixture): Fixture {
  return { ...base, workspaceId: seeded.workspaceId, ownerId: seeded.userId };
}

describe("form_process.node_entered", () => {
  it("starting a process fires one run for the first step", async () => {
    const seeded = await seedProcessFixture(prisma);
    const pfx = processFixture(seeded, await buildFixture());
    const rule = await seedRule(pfx, {
      projectId: null,
      trigger: { type: "form_process.node_entered", config: { templateId: seeded.templateId, nodeId: "stage_2_audience" } },
    });
    await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await expectRunOnce(rule, await runCaptured());
  });

  it("a step that the process has not reached does not fire the rule", async () => {
    const seeded = await seedProcessFixture(prisma);
    const pfx = processFixture(seeded, await buildFixture());
    const rule = await seedRule(pfx, {
      projectId: null,
      trigger: { type: "form_process.node_entered", config: { templateId: seeded.templateId, nodeId: "stage_5_message" } },
    });
    await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await expectNoRun(rule, await runCaptured());
  });
});

describe("form_process.node_completed", () => {
  it("completing the first step fires one run", async () => {
    const seeded = await seedProcessFixture(prisma);
    const pfx = processFixture(seeded, await buildFixture());
    const rule = await seedRule(pfx, {
      projectId: null,
      trigger: { type: "form_process.node_completed", config: { templateId: seeded.templateId, nodeId: "stage_2_audience" } },
    });
    const started = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, started.instanceId, "stage_2_audience", seeded.userId, "sub-stage_2_audience", {}));
    await expectRunOnce(rule, await runCaptured());
  });

  it("a step that was only entered, not completed, does not fire the rule", async () => {
    const seeded = await seedProcessFixture(prisma);
    const pfx = processFixture(seeded, await buildFixture());
    const rule = await seedRule(pfx, {
      projectId: null,
      trigger: { type: "form_process.node_completed", config: { templateId: seeded.templateId, nodeId: "stage_3_design" } },
    });
    const started = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, started.instanceId, "stage_2_audience", seeded.userId, "sub-stage_2_audience", {}));
    await expectNoRun(rule, await runCaptured());
  });
});
