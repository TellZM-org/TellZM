/**
 * Wire authority rows (spec 080, fix round 24e). Every action type a wire may use (wire.service's VALID_ACTION_TYPES)
 * has a row or is explicitly refused; the rows added for notification, email, page, integration, branch and calendar
 * actions are tested refused and allowed. Runs against the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { addMember } from "../../../lib/workflow/actions/__tests__/action-fixtures.js";
import type { OwnerContext } from "../../../lib/workflow/actions/registry.js";
import {
  WIRE_ACTION_UNSUPPORTED,
  WIRE_CANNOT_EDIT_CALENDAR,
  WIRE_NAME_OUTSIDE_WORKSPACE,
  WIRE_NOT_MEMBER,
  wireAuthority,
  wireCapabilityRefusal,
} from "../authority.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const BRANCH_REFUSED = "Branches cannot be used in an app wire";

/** The action types wire.service accepts, read from its source (the set is private to that module). */
function validActionTypes(): string[] {
  const source = readFileSync(new URL("../../apps/wire.service.ts", import.meta.url), "utf8");
  const block = /const VALID_ACTION_TYPES = new Set<string>\(\[([\s\S]*?)\]\s*satisfies/.exec(source);
  return [...(block?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
}

let world: TwoWorkspaceWorld;
let workspaceId: string;
let ownerId: string;
let editorId: string;

const creatorOf = (userId: string): OwnerContext => ({ prisma, ownerId: userId, workspaceId });

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.b.workspace.id;
  ownerId = world.b.owner.id;
  editorId = await addMember(workspaceId);
});

/** A user who is not a member of workspace B. */
async function outsider(): Promise<string> {
  const user = await prisma.user.create({ data: { clerkId: `out_${sfx()}`, email: `out-${sfx()}@local`, name: "Out" } });
  return user.id;
}

async function subCalendarIn(ws: string, createdBy: string): Promise<string> {
  const row = await prisma.subCalendar.create({
    data: { workspaceId: ws, createdById: createdBy, name: `Cal ${sfx()}`, color: "#7C6FF7", scope: "WORKSPACE" },
  });
  return row.id;
}

describe("every action a wire may use has a row, or is explicitly refused", () => {
  it("each member of VALID_ACTION_TYPES is answered by a row (never 'unsupported'), and the list is the expected one", async () => {
    const types = validActionTypes();
    // The guard: a change to wire.service's list must come with a row here (this count is the list's size today).
    expect(types).toHaveLength(18);
    for (const type of types) {
      expect(await wireCapabilityRefusal(creatorOf(ownerId), type, {})).not.toBe(WIRE_ACTION_UNSUPPORTED);
      expect(await wireAuthority(creatorOf(ownerId), { targetAction: type, actionConfig: {} }, undefined)).not.toBe(
        WIRE_ACTION_UNSUPPORTED,
      );
    }
  });
});

describe("notification.send and email.send: no capability, active membership only", () => {
  for (const type of ["notification.send", "email.send"]) {
    it(`${type} is allowed for an active member who holds no workspace capability`, async () => {
      expect(await wireAuthority(creatorOf(editorId), { targetAction: type, actionConfig: {} }, undefined)).toBeNull();
    });

    it(`${type} is refused for a person who is not a member of the workspace`, async () => {
      expect(await wireAuthority(creatorOf(await outsider()), { targetAction: type, actionConfig: {} }, undefined)).toBe(
        WIRE_NOT_MEMBER,
      );
    });
  }
});

describe("page.create: active membership; the project and parent page must be in the workspace", () => {
  it("allowed for an active member with no project or parent named", async () => {
    expect(
      await wireAuthority(creatorOf(editorId), { targetAction: "page.create", actionConfig: { title: "Brief" } }, undefined),
    ).toBeNull();
  });

  it("refused for a non-member", async () => {
    expect(await wireAuthority(creatorOf(await outsider()), { targetAction: "page.create", actionConfig: {} }, undefined)).toBe(
      WIRE_NOT_MEMBER,
    );
  });

  it("refused when the project named belongs to another workspace", async () => {
    const foreign = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "Foreign", slug: `f-${sfx()}` },
    });
    expect(
      await wireAuthority(creatorOf(editorId), { targetAction: "page.create", actionConfig: { projectId: foreign.id } }, undefined),
    ).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
  });
});

describe("integration.push: manage_integrations, and the integration must be in the workspace", () => {
  it("refused for a creator without manage_integrations", async () => {
    expect(
      await wireAuthority(creatorOf(editorId), { targetAction: "integration.push", actionConfig: {} }, undefined),
    ).toBe("The app's creator does not hold manage integrations");
  });

  it("allowed for the owner when the settings name no integration (nothing to look up)", async () => {
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "integration.push", actionConfig: {} }, undefined)).toBeNull();
  });

  it("refused when the integration named is not in the workspace", async () => {
    expect(
      await wireAuthority(creatorOf(ownerId), { targetAction: "integration.push", actionConfig: { integrationId: `missing-${sfx()}` } }, undefined),
    ).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
  });
});

describe("conditional_branch: refused in wires, at save and at run", () => {
  it("refused at save for the owner, with the branch wording", async () => {
    expect(await wireCapabilityRefusal(creatorOf(ownerId), "conditional_branch", {})).toBe(BRANCH_REFUSED);
  });

  it("refused at run for the owner, before any lookup", async () => {
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "conditional_branch", actionConfig: {} }, undefined)).toBe(
      BRANCH_REFUSED,
    );
  });
});

describe("calendar.create_event: a named sub-calendar must be in the workspace and editable; naming none passes", () => {
  it("passes when the settings name no sub-calendar (the executor fails the step: 'subCalendarId required')", async () => {
    expect(await wireAuthority(creatorOf(ownerId), { targetAction: "calendar.create_event", actionConfig: {} }, undefined)).toBeNull();
  });

  it("allowed for the owner on a workspace sub-calendar named by the settings", async () => {
    const sub = await subCalendarIn(workspaceId, ownerId);
    expect(
      await wireAuthority(creatorOf(ownerId), { targetAction: "calendar.create_event", actionConfig: { subCalendarId: sub } }, undefined),
    ).toBeNull();
  });

  it("refused when the sub-calendar named belongs to another workspace", async () => {
    const foreign = await subCalendarIn(world.a.workspace.id, world.a.owner.id);
    expect(
      await wireAuthority(creatorOf(ownerId), { targetAction: "calendar.create_event", actionConfig: { subCalendarId: foreign } }, undefined),
    ).toBe(WIRE_NAME_OUTSIDE_WORKSPACE);
  });

  it("refused for a creator who is not an active member, even with a sub-calendar named", async () => {
    const sub = await subCalendarIn(workspaceId, ownerId);
    expect(
      await wireAuthority(creatorOf(await outsider()), { targetAction: "calendar.create_event", actionConfig: { subCalendarId: sub } }, undefined),
    ).toBe(WIRE_NOT_MEMBER);
  });

  it("the saver's check at save: a sub-calendar of another workspace is refused by name", async () => {
    const foreign = await subCalendarIn(world.a.workspace.id, world.a.owner.id);
    expect(await wireCapabilityRefusal(creatorOf(ownerId), "calendar.create_event", { subCalendarId: foreign })).toBe(
      WIRE_NAME_OUTSIDE_WORKSPACE,
    );
  });

  it("the saver's check at save: a sub-calendar the saver cannot edit is refused in the saver's words", async () => {
    // The owner creates a calendar; the saver is an outsider with no membership, so the save check refuses them.
    const sub = await subCalendarIn(workspaceId, ownerId);
    const refusal = await wireCapabilityRefusal(creatorOf(await outsider()), "calendar.create_event", { subCalendarId: sub });
    expect(refusal).not.toBeNull();
    expect(refusal).not.toBe(WIRE_CANNOT_EDIT_CALENDAR);
  });
});
