/**
 * Spec 078 T239 item 3 — `email.send` put the rule's saved config straight on
 * the email queue. Whoever may edit workflows could therefore choose the job
 * type, the recipient, the wording and the button link of a mail sent from the
 * platform's address. The server now builds the job: members of the rule's
 * workspace only, a fixed type, and nothing from the config but subject and
 * body (owner decision 2026-12-13).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { WorkflowAction } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { executeAction, type ExecutorContext } from "../action-executor.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

const add = vi.fn();

let world: TwoWorkspaceWorld;

const action = (config: Record<string, unknown>) =>
  ({ type: "email.send", config }) as unknown as WorkflowAction;

const context = (): ExecutorContext => ({
  about: { workspaceId: world.b.workspace.id },
  trigger: { type: "task.status_changed", payload: {} },
  task: { id: "t1", workspaceId: world.b.workspace.id, creatorId: world.b.owner.id, assigneeId: null },
  workspace: { id: world.b.workspace.id, name: "B" },
  actor: { id: world.b.owner.id, name: "Owner", email: "owner@local" },
  depth: 0,
});

const run = (config: Record<string, unknown>) =>
  executeAction(prisma, action(config), context(), false, {
    emails: { add },
    webhooks: { add: vi.fn() },
    workflowRules: { add: vi.fn() },
  } as never);

const sent = () => add.mock.calls.map((call) => call[1] as Record<string, unknown>);

beforeEach(async () => {
  add.mockReset();
  world = await seedTwoWorkspaces();
});

describe("email.send builds the job itself", () => {
  it("queues nothing for an address outside the workspace", async () => {
    const result = await run({
      type: "billing.plan_changed",
      to: "victim@example.com",
      title: "Your payment failed",
      data: { url: "https://evil.example" },
    });
    expect(add).not.toHaveBeenCalled();
    expect(result.status).toBe("skipped");
  });

  it("takes only subject and body from the config", async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: world.b.owner.id } });
    await run({
      type: "company_invite",
      to: owner.email,
      subject: "Weekly summary",
      body: "Done",
      data: { url: "https://evil.example" },
      replyTo: "attacker@example.com",
    });
    expect(sent()).toEqual([
      { type: "workflow_email", to: owner.email, userId: owner.id, about: { workspaceId: world.b.workspace.id }, title: "Weekly summary", body: "Done" },
    ]);
  });

  it("control: 'creator' and a member id resolve to that member, once each", async () => {
    await run({ to: ["creator", world.b.owner.id], subject: "S", body: "B" });
    expect(sent()).toHaveLength(1);
  });

  it("drops a member of another workspace", async () => {
    const stranger = await prisma.user.findUniqueOrThrow({ where: { id: world.a.owner.id } });
    await run({ to: [stranger.id, stranger.email], subject: "S", body: "B" });
    expect(add).not.toHaveBeenCalled();
  });
});

// The save-time check moved to writeWorkflowDefinition: a recipient outside the
// workspace is refused there (definition.service.test.ts, "foreign-workspace
// recipient"), so this file only covers what the executor queues.
