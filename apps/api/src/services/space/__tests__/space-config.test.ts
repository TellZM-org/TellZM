import { describe, it, expect } from "vitest";
import {
  DEFAULT_SPACE_BEHAVIOUR,
  SpaceBehaviourConfigSchema,
  resolveSpaceBehaviour,
} from "@axon/shared-types";

describe("space behaviour config", () => {
  it("an unconfigured space resolves to the generic defaults", () => {
    // Absent config means defaults — no migration, no backfill.
    expect(resolveSpaceBehaviour(null)).toEqual(DEFAULT_SPACE_BEHAVIOUR);
    expect(resolveSpaceBehaviour(undefined)).toEqual(DEFAULT_SPACE_BEHAVIOUR);
    expect(resolveSpaceBehaviour({})).toEqual(DEFAULT_SPACE_BEHAVIOUR);
  });

  it("defaults keep today's wording so existing spaces read unchanged", () => {
    expect(DEFAULT_SPACE_BEHAVIOUR.itemNoun).toBe("Entry");
    expect(DEFAULT_SPACE_BEHAVIOUR.itemNounPlural).toBe("Entries");
  });

  it("a partial config is merged over the defaults, not replaced by them", () => {
    const r = resolveSpaceBehaviour({ itemNoun: "Campaign", itemNounPlural: "Campaigns" });
    expect(r.itemNoun).toBe("Campaign");
    expect(r.enabledViewTypes).toEqual(DEFAULT_SPACE_BEHAVIOUR.enabledViewTypes);
    expect(r.requiredFieldIds).toEqual([]);
  });

  it("a malformed config falls back to defaults rather than throwing", () => {
    // A space row is not worth 500-ing over; bad config degrades to generic.
    expect(resolveSpaceBehaviour({ itemNoun: 42 })).toEqual(DEFAULT_SPACE_BEHAVIOUR);
    expect(resolveSpaceBehaviour("nonsense")).toEqual(DEFAULT_SPACE_BEHAVIOUR);
    expect(resolveSpaceBehaviour([1, 2, 3])).toEqual(DEFAULT_SPACE_BEHAVIOUR);
  });

  it("the resolver returns a fresh array each time — no shared mutable default", () => {
    const a = resolveSpaceBehaviour(null);
    a.enabledViewTypes.push("table");
    expect(resolveSpaceBehaviour(null).enabledViewTypes)
      .toEqual(DEFAULT_SPACE_BEHAVIOUR.enabledViewTypes);
  });

  it("rejects an empty noun — a space whose items have no name is unusable", () => {
    expect(SpaceBehaviourConfigSchema.safeParse({ itemNoun: "" }).success).toBe(false);
  });

  it("rejects an unknown view type", () => {
    expect(SpaceBehaviourConfigSchema.safeParse({ enabledViewTypes: ["gantt"] }).success)
      .toBe(false);
  });

  it("an empty enabledViewTypes is rejected — a space must offer at least one view", () => {
    expect(SpaceBehaviourConfigSchema.safeParse({ enabledViewTypes: [] }).success).toBe(false);
  });
});

// ─── persistence ────────────────────────────────────────────────────────────

import { beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { createSpace, getSpace, updateSpace } from "../space.service.js";

describe("space behaviour persistence", () => {
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: {
        clerkId: `c_${Math.random().toString(36).slice(2)}`,
        email: `b${Math.random().toString(36).slice(2, 8)}@local`,
        name: "B",
        updatedAt: new Date(),
      },
    });
    const company = await prisma.company.create({
      data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "WS",
        slug: `ws-${Math.random().toString(36).slice(2, 10)}`,
        companyId: company.id,
        updatedAt: new Date(),
      },
    });
    workspaceId = ws.id;
    userId = user.id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "MEMBER" } });
  });

  async function makeSpace(name: string): Promise<string> {
    const r = await createSpace(prisma, { workspaceId, createdById: userId, name });
    if ("error" in r) throw new Error(r.message);
    return r.data.id;
  }

  it("a space with no config exposes the defaults on its DTO", async () => {
    const id = await makeSpace("Plain");
    const dto = await getSpace(prisma, id);
    if ("error" in dto) throw new Error(dto.message);
    expect(dto.data.behaviour).toEqual(DEFAULT_SPACE_BEHAVIOUR);
  });

  it("updateSpace stores a partial config and getSpace returns it merged", async () => {
    const id = await makeSpace("Campaigns");
    const u = await updateSpace(prisma, id, {
      config: { itemNoun: "Campaign", itemNounPlural: "Campaigns" },
    });
    expect("error" in u).toBe(false);

    const dto = await getSpace(prisma, id);
    if ("error" in dto) throw new Error(dto.message);
    expect(dto.data.behaviour.itemNoun).toBe("Campaign");
    expect(dto.data.behaviour.itemNounPlural).toBe("Campaigns");
    // Unset keys still come from the defaults — merge on read, not replace.
    expect(dto.data.behaviour.enabledViewTypes)
      .toEqual(DEFAULT_SPACE_BEHAVIOUR.enabledViewTypes);
    expect(dto.data.behaviour.requiredFieldIds).toEqual([]);
  });

  it("a second write replaces the stored blob rather than deep-merging it", async () => {
    // Storage is last-write-wins on the whole object; only READ merges over
    // defaults. Pinning this stops a later change from quietly making partial
    // writes additive, which would make a value impossible to clear.
    const id = await makeSpace("Twice");
    await updateSpace(prisma, id, { config: { itemNoun: "One", itemNounPlural: "Ones" } });
    await updateSpace(prisma, id, { config: { itemNoun: "Two", itemNounPlural: "Twos" } });
    const dto = await getSpace(prisma, id);
    if ("error" in dto) throw new Error(dto.message);
    expect(dto.data.behaviour.itemNoun).toBe("Two");
  });
});
