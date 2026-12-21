import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import type { ProjectedRecord } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import {
  loadEntryPeopleNames,
  attachEntryPeopleNames,
} from "../space-entry-community.service.js";

/**
 * Creator and assignee names are resolved in ONE batched user query and
 * attached as `__createdByName` / `__assigneeName`.
 *
 * The case worth guarding is a space with no assignee field, or with nobody
 * assigned. The loader used to bail out on those checks alone — correct for
 * assignees, but it would silently drop every "Created by", since creators
 * exist regardless of how the space is configured.
 */

const EMPTY_CONFIG = {} as Prisma.InputJsonValue;

type Fx = {
  tableId: string;
  titleId: string;
  assigneeFieldId: string;
  authorId: string;
  assigneeUserId: string;
};

async function seed(withAssigneeField: boolean): Promise<Fx> {
  const author = await prisma.user.create({
    data: {
      id: `pl-author-${Math.random().toString(36).slice(2, 8)}`,
      clerkId: `clerk_a_${Math.random().toString(36).slice(2, 8)}`,
      email: "author@local",
      name: "Ada Author",
      updatedAt: new Date(),
    },
  });
  const assignee = await prisma.user.create({
    data: {
      id: `pl-assignee-${Math.random().toString(36).slice(2, 8)}`,
      clerkId: `clerk_b_${Math.random().toString(36).slice(2, 8)}`,
      email: "assignee@local",
      name: "Ben Assignee",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "PL Co", slug: `plco-${Math.random().toString(36).slice(2, 10)}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "PL Workspace",
      slug: `pl-ws-${Math.random().toString(36).slice(2, 10)}`,
      companyId: company.id,
      updatedAt: new Date(),
    },
  });
  const table = await prisma.baseTable.create({
    data: {
      workspaceId: workspace.id,
      name: "People Space",
      createdById: author.id,
      updatedAt: new Date(),
    },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY_CONFIG, position: 0, isPrimary: true },
  });
  let assigneeFieldId = "";
  if (withAssigneeField) {
    const f = await prisma.baseField.create({
      data: {
        tableId: table.id,
        name: "Assignee",
        type: "user",
        config: { type: "user" } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    assigneeFieldId = f.id;
  }
  await prisma.space.create({
    data: {
      workspaceId: workspace.id,
      tableId: table.id,
      name: "People Space",
      slug: `people-space-${Math.random().toString(36).slice(2, 10)}`,
      createdById: author.id,
      updatedAt: new Date(),
    },
  });
  return {
    tableId: table.id,
    titleId: title.id,
    assigneeFieldId,
    authorId: author.id,
    assigneeUserId: assignee.id,
  };
}

function record(fx: Fx, values: Record<string, unknown>): ProjectedRecord {
  return {
    id: `rec-${Math.random().toString(36).slice(2, 10)}`,
    sourceRef: { kind: "custom", id: fx.tableId },
    values: values as ProjectedRecord["values"],
    isReadOnly: false,
    createdById: fx.authorId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function assertNames(map: Record<string, string>, fx: Fx): void {
  expect(map, "__userNames should be attached").toBeTruthy();
  expect(map[fx.assigneeUserId]).toBe("Ben Assignee");
  expect(map[fx.authorId]).toBe("Ada Author");
}

describe("entry people enrichment", () => {
  let fx: Fx;

  describe("space WITH an assignee field", () => {
    beforeEach(async () => {
      fx = await seed(true);
    });

    it("attaches both the creator and the assignee", async () => {
      const items = [
        record(fx, { [fx.titleId]: "x", [fx.assigneeFieldId]: { userId: fx.assigneeUserId } }),
      ];
      const lookup = await loadEntryPeopleNames(prisma, items);
      const [out] = attachEntryPeopleNames(items, lookup);
      expect(out?.values["__createdByName"]).toBe("Ada Author");
      expect(out?.values["__assigneeName"]).toBe("Ben Assignee");
    });

    it("attaches the creator even when nobody is assigned", async () => {
      // The regression: an unassigned entry must still show its author.
      const items = [record(fx, { [fx.titleId]: "x" })];
      const lookup = await loadEntryPeopleNames(prisma, items);
      const [out] = attachEntryPeopleNames(items, lookup);
      expect(out?.values["__createdByName"]).toBe("Ada Author");
      expect(out?.values["__assigneeName"]).toBeUndefined();
    });
  });

  describe("space WITHOUT an assignee field", () => {
    beforeEach(async () => {
      fx = await seed(false);
    });

    it("still attaches the creator", async () => {
      // The other half of the regression: no user field at all on the table.
      const items = [record(fx, { [fx.titleId]: "x" })];
      const lookup = await loadEntryPeopleNames(prisma, items);
      const [out] = attachEntryPeopleNames(items, lookup);
      expect(out?.values["__createdByName"]).toBe("Ada Author");
    });
  });

  describe("every user field, not just the first", () => {
    it("names a SECOND user field, which __assigneeName never covered", async () => {
      // A space with "Assignee" and "Reviewer" used to return a bare id for the
      // reviewer — unreadable wherever the raw values are consumed.
      fx = await seed(true);
      const reviewer = await prisma.baseField.create({
        data: {
          tableId: fx.tableId,
          name: "Reviewer",
          type: "user",
          config: { type: "user" } as Prisma.InputJsonValue,
          position: 2,
          isPrimary: false,
        },
      });
      const items = [
        record(fx, {
          [fx.titleId]: "x",
          [fx.assigneeFieldId]: { userId: fx.assigneeUserId },
          [reviewer.id]: { userId: fx.authorId },
        }),
      ];
      const lookup = await loadEntryPeopleNames(prisma, items);
      const [out] = attachEntryPeopleNames(items, lookup);

      const map = out?.values["__userNames"] as Record<string, string>;
      assertNames(map, fx);
    });
  });

  describe("edge cases", () => {
    beforeEach(async () => {
      fx = await seed(true);
    });

    it("leaves the key absent for an unresolvable creator rather than writing an id", async () => {
      const items = [{ ...record(fx, { [fx.titleId]: "x" }), createdById: "user-that-does-not-exist" }];
      const lookup = await loadEntryPeopleNames(prisma, items);
      const [out] = attachEntryPeopleNames(items, lookup);
      expect(out?.values["__createdByName"]).toBeUndefined();
    });

    it("handles an empty page without querying", async () => {
      const lookup = await loadEntryPeopleNames(prisma, []);
      expect(lookup.names.size).toBe(0);
      expect(attachEntryPeopleNames([], lookup)).toEqual([]);
    });

    it("resolves many entries sharing one author without duplicating them", async () => {
      const items = [
        record(fx, { [fx.titleId]: "a" }),
        record(fx, { [fx.titleId]: "b" }),
        record(fx, { [fx.titleId]: "c" }),
      ];
      const lookup = await loadEntryPeopleNames(prisma, items);
      // One entry in the map for the single distinct author — the batch
      // dedupes rather than issuing work per record.
      expect(lookup.names.size).toBe(1);
      const out = attachEntryPeopleNames(items, lookup);
      expect(out.every((i) => i.values["__createdByName"] === "Ada Author")).toBe(true);
    });
  });
});
