/**
 * A new address counts as a change of the workflows that send there (spec 088, FR-029). Runs against the test database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities, type workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { addressHash } from "../../../lib/address-hash.js";
import type { ActionRunContext } from "../../../lib/workflow/actions/registry.js";
import { webhookDeliver } from "../../../lib/workflow/actions/webhook-deliver.js";
import { processWebhookJob } from "../../../workers/webhook.worker.js";
import { updateWebhookEndpoint } from "../../integration.service.js";
import { ADDRESS_WAITS, confirmAddress } from "../address-change.service.js";
import { getWorkflowDetail, saveWorkflowDefinition, setRuleState } from "../workflow.service.js";

const { dispatch } = vi.hoisted(() => ({ dispatch: vi.fn(async (_db: unknown, _notice: { userId: string }) => ({})) }));
vi.mock("../../notification-dispatcher.service.js", async (original) => ({ ...(await original<object>()), dispatchNotification: dispatch }));

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const OLD = "https://example.com/old";
const NEW = "https://example.com/new";

let workspaceId: string;
let adminId: string;
let ownerId: string;
let editorId: string;
/** Holds "Manage Integrations" and may not change workflows. */
let changerId: string;
let endpointId: string;
let workflowId: string;

async function person(rights: Partial<Capabilities>): Promise<string> {
  const user = await prisma.user.create({ data: { clerkId: `a_${sfx()}`, email: `${sfx()}@local`, name: "Person" } });
  const role = await prisma.workspaceRole.create({
    data: { workspaceId, name: `Role ${sfx()}`, isBuiltIn: false, capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, ...rights } },
  });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true, roleId: role.id } });
  return user.id;
}

function ruleOf(steps: workflowV2.Step[], isActive = true): workflowV2.RuleInput {
  return { trigger: { type: "task.created", config: {} }, conditions: { match: "all", items: [] }, steps, layout: {}, isActive, runOnWorkflowChanges: false };
}
const sending = (id = "s1"): workflowV2.Step => ({ id, kind: "action", type: "webhook.deliver", config: { endpointId }, stopOnError: true });
const branch = (step: workflowV2.Step): workflowV2.Step => ({ id: "b1", kind: "branch", conditions: { match: "all", items: [] }, then: [], else: [step] });

async function save(actorId: string, rules: workflowV2.RuleInput[], name = "Orders"): Promise<void> {
  const { version } = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId }, select: { version: true } });
  expect(await saveWorkflowDefinition(prisma, { workflowId, save: { version, name, rules }, actorId })).toMatchObject({ ok: true });
}
/** What the step that sends does in a run now. */
const step = async () => {
  const outcome = await webhookDeliver.plan({
    prisma, workspaceId, ownerId, config: { endpointId }, stepId: "s1", context: { actorId: null }, source: { workflowId, ruleId: "r", runId: "run" },
  } as unknown as ActionRunContext);
  return outcome.status === "skipped" ? outcome.plainReason : outcome.status;
};
const move = (userId: string, url = NEW) => updateWebhookEndpoint(prisma, endpointId, userId, { url });
const confirm = (userId: string, url = NEW) => confirmAddress(prisma, { workflowId, endpointId, url, userId });
const shownTo = async (userId: string) => {
  const detail = await getWorkflowDetail(prisma, workflowId, userId);
  return "error" in detail ? detail.error : detail.waitingAddresses;
};

beforeEach(async () => {
  const world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  adminId = world.b.owner.id;
  ownerId = await person({ manage_integrations: true, manage_workflows: true });
  editorId = await person({ manage_integrations: true, manage_workflows: true });
  changerId = await person({ manage_integrations: true, manage_workflows: false });
  endpointId = (await prisma.webhookEndpoint.create({ data: { workspaceId, name: "Orders", events: [], isInbound: false, secret: "s", url: OLD, createdById: ownerId } })).id;
  workflowId = (await prisma.workflow.create({ data: { workspaceId, name: "Orders", createdById: ownerId, ownerId } })).id;
  await save(ownerId, [ruleOf([branch(sending())])]);
  expect(await step()).toBe("succeeded");
  dispatch.mockClear();
});

describe("somebody who neither owns the workflow nor is an admin", () => {
  it.each([["may not change workflows", () => changerId], ["may change workflows", () => editorId]])("and %s: nothing goes to the new address", async (_who, id) => {
    expect(await move(id())).toMatchObject({ data: { url: NEW, waitingWorkflows: 1 } });
    expect(await step()).toBe(ADDRESS_WAITS);
    expect(dispatch.mock.calls.map(([, notice]) => notice.userId).sort()).toEqual([adminId, ownerId].sort());
  });

  it("changes the name, or sends the same address: nothing waits", async () => {
    await updateWebhookEndpoint(prisma, endpointId, changerId, { name: "New name", url: OLD, isActive: true });
    expect(await step()).toBe("succeeded");
  });

  it("changes back and forth: it goes on waiting, and one notice was sent", async () => {
    await move(changerId);
    await move(changerId, OLD);
    expect(await step()).toBe(ADDRESS_WAITS);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("holds only the workflows that send there, the ones with a running older version too", async () => {
    const other = await prisma.workflow.create({ data: { workspaceId, name: "Other", createdById: ownerId, ownerId } });
    // The step is gone from the rules, and that change waits: the version before goes on.
    const template = await prisma.template.create({ data: { workspaceId, name: "Launch", structure: { sections: [] } } });
    await save(editorId, [ruleOf([{ id: "p1", kind: "action", type: "project.create_from_template", config: { templateId: template.id, name: "Launch" }, stopOnError: true }])]);
    expect(await move(editorId)).toMatchObject({ data: { waitingWorkflows: 1 } });
    expect(await step()).toBe(ADDRESS_WAITS);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: other.id } })).heldEndpointIds).toEqual([]);
  });

  it("what stands in the queue for the old address does not go to the new one", async () => {
    await move(ownerId);
    expect(await processWebhookJob({ endpointId, workspaceId, addressHash: addressHash(OLD) }, { id: "j1" })).toEqual({ skipped: true, reason: "The address was changed after this was sent" });
  });
});

describe("the owner and an admin", () => {
  it("change the address, and the workflow goes on", async () => {
    for (const who of [ownerId, adminId]) {
      expect(await move(who, `https://example.com/${who}`)).toMatchObject({ data: { waitingWorkflows: 0 } });
      expect(await step()).toBe("succeeded");
    }
  });

  it("confirm the address they see; an editor sees no address and cannot confirm", async () => {
    for (const who of [ownerId, adminId]) {
      await move(changerId, `${NEW}/${who}`);
      expect(await shownTo(editorId)).toEqual([{ endpointId, name: "Orders", url: null }]);
      expect(await confirm(editorId, `${NEW}/${who}`)).toMatchObject({ error: "FORBIDDEN" });
      expect(await shownTo(who)).toEqual([{ endpointId, name: "Orders", url: `${NEW}/${who}` }]);
      expect(await confirm(who, `${NEW}/${who}`)).toEqual({ ok: true });
      expect(await step()).toBe("succeeded");
      expect(await shownTo(who)).toEqual([]);
    }
  });

  it("do not confirm an address that was changed again meanwhile", async () => {
    await move(changerId);
    await move(changerId, `${NEW}/2`);
    expect(await confirm(ownerId)).toMatchObject({ error: "CONFLICT" });
    expect(await step()).toBe(ADDRESS_WAITS);
  });

  it("end the wait with an address of their own", async () => {
    await move(changerId);
    await move(ownerId, OLD);
    expect(await step()).toBe("succeeded");
  });

  it("nothing else ends it: no save, no switch, no step made anew, no approval", async () => {
    await move(changerId);
    await save(ownerId, [ruleOf([sending("s2")])]);
    await save(adminId, [ruleOf([])]);
    await save(editorId, [ruleOf([sending("s3")], false)]);
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId } });
    expect(await setRuleState(prisma, workflowId, rule.id, adminId, true)).toHaveProperty("data");
    expect(await step()).toBe(ADDRESS_WAITS);
  });

  it("an address waits by itself, whatever is decided about another one", async () => {
    const second = await prisma.webhookEndpoint.create({ data: { workspaceId, name: "Second", events: [], isInbound: false, secret: "s", url: OLD, createdById: ownerId } });
    await save(ownerId, [ruleOf([sending(), { ...sending("s2"), config: { endpointId: second.id } } as workflowV2.Step])]);
    await move(changerId);
    await updateWebhookEndpoint(prisma, second.id, changerId, { url: NEW });
    expect(await confirmAddress(prisma, { workflowId, endpointId: second.id, url: NEW, userId: ownerId })).toEqual({ ok: true });
    expect(await step()).toBe(ADDRESS_WAITS);
  });
});
