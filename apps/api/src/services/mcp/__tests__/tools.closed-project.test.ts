/** Spec 086, T015: for an assistant a closed project, and everything in it, is as missing as an invented id. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld, type ProjectThings } from "../../../routes/__tests__/closed-project-world.js";
import * as tenancy from "../tools/tenancy.js";
import { stubToolContext } from "../tool-registry.js";
import type { ToolContext } from "../tools/types.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

function as(person: { id: string }, purpose: "read" | "change" = "read"): ToolContext {
  const stub = stubToolContext();
  return { ...stub, prisma, purpose, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } };
}
const outcome = async (run: Promise<void>): Promise<string> => run.then(() => "open", (err: Error) => err.message);

/** Every shared check that is given something of a project. */
const CHECKS: Record<string, [check: (ctx: ToolContext, id: string) => Promise<void>, id: (t: ProjectThings) => string]> = {
  project: [tenancy.assertProjectInWorkspace, (t) => t.projectId],
  section: [tenancy.assertSectionInWorkspace, (t) => t.sectionId],
  field: [tenancy.assertProjectFieldInWorkspace, (t) => t.fieldId],
  process: [tenancy.assertProcessInWorkspace, (t) => t.processId],
  task: [tenancy.assertTaskInWorkspace, (t) => t.taskId],
  item: [tenancy.assertChecklistItemInWorkspace, (t) => t.itemId],
  comment: [tenancy.assertTaskCommentInWorkspace, (t) => t.commentId],
  file: [tenancy.assertAttachmentInWorkspace, (t) => t.fileId],
  page: [tenancy.assertPageInWorkspace, (t) => t.pageId],
  "calendar entry of a project": [(ctx, id) => tenancy.assertCalendarEntityInWorkspace(ctx, "PROJECT", id), (t) => t.projectId],
  "source of an entry: project": [(ctx, id) => tenancy.assertFormSourceEntityInWorkspace(ctx, "project", id), (t) => t.projectId],
  "source of an entry: page": [(ctx, id) => tenancy.assertFormSourceEntityInWorkspace(ctx, "page", id), (t) => t.pageId],
  "bucket: task": [(ctx, id) => tenancy.assertBucketEntityInWorkspace(ctx, "TASK", id), (t) => t.taskId],
  "bucket: project": [(ctx, id) => tenancy.assertBucketEntityInWorkspace(ctx, "PROJECT", id), (t) => t.projectId],
  "bucket: section": [(ctx, id) => tenancy.assertBucketEntityInWorkspace(ctx, "SECTION", id), (t) => t.sectionId],
  "relation: project": [(ctx, id) => tenancy.assertCrossEntityTargetInWorkspace(ctx, "project", id), (t) => t.projectId],
  "relation: task": [(ctx, id) => tenancy.assertCrossEntityTargetInWorkspace(ctx, "task", id), (t) => t.taskId],
  "relation: section": [(ctx, id) => tenancy.assertCrossEntityTargetInWorkspace(ctx, "section", id), (t) => t.sectionId],
};

describe("the shared checks of the assistant's tools", () => {
  it("answer for a closed project like for an invented id, and let everything of an open one through", async () => {
    const lena = as(w.lena);
    for (const [name, [check, id]] of Object.entries(CHECKS)) {
      const invented = await outcome(check(lena, "clinvented0000"));
      expect(invented, name).toMatch(/not found$/);
      expect([await outcome(check(lena, id(w.b))), await outcome(check(as(w.nils), id(w.a)))], name).toEqual([invented, invented]);
      expect([await outcome(check(lena, id(w.a))), await outcome(check(as(w.tarek), id(w.b)))], name).toEqual(["open", "open"]);
    }
  });

  it("open an assigned task and the tasks below it, and nothing else of its project", async () => {
    const lena = as(w.lena, "change");
    expect(await outcome(tenancy.assertTaskInWorkspace(lena, w.assignedGrandchildId))).toBe("open");
    expect(await outcome(tenancy.assertProjectInWorkspace(lena, w.b.projectId))).toBe("Project not found");
  });

  it("refuse a guest every change of a project they can see, but not their own bucket", async () => {
    const gina = as(w.gina, "change");
    expect(await outcome(tenancy.assertProjectInWorkspace(gina, w.a.projectId))).toMatch(/^Forbidden/);
    expect(await outcome(tenancy.assertTaskCommentInWorkspace(gina, w.a.commentId))).toMatch(/^Forbidden/);
    expect(await outcome(tenancy.assertTaskInWorkspace(gina, w.b.taskId))).toBe("Task not found");
    expect(await outcome(tenancy.assertBucketEntityInWorkspace(gina, "TASK", w.a.taskId))).toBe("open");
  });
});
