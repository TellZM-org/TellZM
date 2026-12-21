import { describe, expect, it, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";

vi.mock("../../../edition/entitlements.js", () => ({
  assertCanCreate: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("../../task.service.js", () => ({
  insertTaskRow: vi.fn().mockResolvedValue({ taskId: "t-new", event: "created" }),
}));
vi.mock("../../task-events.js", () => ({
  publishTaskChanges: vi.fn().mockResolvedValue(undefined),
}));

import { executeOnCompleteActions } from "../on-complete-actions.js";

describe("on_complete clone_project_process name preset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves $master.name from the primary field when mapping project name", async () => {
    const primaryFieldId = "fld-primary";
    const projectCreate = vi.fn().mockResolvedValue({
      id: "new-p",
      name: "Garden shed",
      slug: "garden",
    });
    const prisma = {
      formProcessInstance: {
        findUnique: vi.fn().mockResolvedValue({
          template: {
            masterTable: {
              primaryFieldId,
              fields: [{ id: primaryFieldId, name: "Activity" }],
            },
          },
        }),
      },
      processTemplate: {
        findUnique: vi.fn().mockResolvedValue({
          id: "pt1",
          workspaceId: "ws1",
          project: {
            name: "Template project",
            slug: "tpl",
            description: null,
            color: null,
            icon: null,
            defaultView: "BOARD",
            documentSections: null,
            metadata: null,
            sections: [],
            tasks: [],
          },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: PrismaClient) => Promise<unknown>) =>
        fn({
          project: { create: projectCreate },
          section: { create: vi.fn().mockResolvedValue({ id: "s1" }) },
        } as unknown as PrismaClient),
      ),
    } as unknown as PrismaClient;

    const results = await executeOnCompleteActions(prisma, {
      actions: [{
        type: "clone_project_process",
        config: {
          process_template_id: "pt1",
          field_mappings: { name: "$master.name" },
        },
      }],
      instanceId: "inst-1",
      workspaceId: "ws1",
      userId: "u1",
      masterValues: { [primaryFieldId]: "Garden shed" },
    });

    expect(results[0]?.status).toBe("ok");
    expect(projectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Garden shed" }),
      }),
    );
  });

  it("resolves $master.name from the first text field when the table has no primary", async () => {
    const textFieldId = "fld-text";
    const projectCreate = vi.fn().mockResolvedValue({
      id: "new-p",
      name: "Shed roof repair",
      slug: "shed",
    });
    const prisma = {
      formProcessInstance: {
        findUnique: vi.fn().mockResolvedValue({
          template: {
            masterTable: {
              primaryFieldId: null,
              fields: [{ id: textFieldId, name: "Activity", type: "text", position: 0, isPrimary: false }],
            },
          },
        }),
      },
      processTemplate: {
        findUnique: vi.fn().mockResolvedValue({
          id: "pt1",
          workspaceId: "ws1",
          project: {
            name: "Template project",
            slug: "tpl",
            description: null,
            color: null,
            icon: null,
            defaultView: "BOARD",
            documentSections: null,
            metadata: null,
            sections: [],
            tasks: [],
          },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: PrismaClient) => Promise<unknown>) =>
        fn({
          project: { create: projectCreate },
          section: { create: vi.fn().mockResolvedValue({ id: "s1" }) },
        } as unknown as PrismaClient),
      ),
    } as unknown as PrismaClient;

    const results = await executeOnCompleteActions(prisma, {
      actions: [{
        type: "clone_project_process",
        config: {
          process_template_id: "pt1",
          field_mappings: { name: "$master.name" },
        },
      }],
      instanceId: "inst-2",
      workspaceId: "ws1",
      userId: "u1",
      masterValues: { [textFieldId]: "Shed roof repair" },
    });

    expect(results[0]?.status).toBe("ok");
    expect(projectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Shed roof repair" }),
      }),
    );
  });
  it("finds the name field by its key when the record holds the trigger form's values (no primary field)", async () => {
    const textFieldId = "fld-text";
    const projectCreate = vi.fn().mockResolvedValue({
      id: "new-p",
      name: "Walk4 Fern",
      slug: "fern",
    });
    const prisma = {
      formProcessInstance: {
        findUnique: vi.fn().mockResolvedValue({
          template: {
            masterTable: {
              primaryFieldId: null,
              fields: [
                { id: textFieldId, name: "Plant", type: "text", position: 0, isPrimary: false },
                { id: "fld-reason", name: "Reason", type: "long_text", position: 1, isPrimary: false },
              ],
            },
          },
        }),
      },
      processTemplate: {
        findUnique: vi.fn().mockResolvedValue({
          id: "pt1",
          workspaceId: "ws1",
          project: {
            name: "Template project",
            slug: "tpl",
            description: null,
            color: null,
            icon: null,
            defaultView: "BOARD",
            documentSections: null,
            metadata: null,
            sections: [],
            tasks: [],
          },
        }),
      },
      $transaction: vi.fn(async (fn: (tx: PrismaClient) => Promise<unknown>) =>
        fn({
          project: { create: projectCreate },
          section: { create: vi.fn().mockResolvedValue({ id: "s1" }) },
        } as unknown as PrismaClient),
      ),
    } as unknown as PrismaClient;

    const results = await executeOnCompleteActions(prisma, {
      actions: [{
        type: "clone_project_process",
        config: {
          process_template_id: "pt1",
          field_mappings: { name: "$master.name" },
        },
      }],
      instanceId: "inst-3",
      workspaceId: "ws1",
      userId: "u1",
      masterValues: { plant: "Walk4 Fern", reason: "Repot it" },
    });

    expect(results[0]?.status).toBe("ok");
    expect(projectCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Walk4 Fern" }),
      }),
    );
  });
});