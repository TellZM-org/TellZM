/** Spec 086: the number beside a bucket is the number of things its owner finds in it. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { listAssignments, listBuckets, updateBucket } from "../bucket.service.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});
const counts = async (userId: string) => (await listBuckets(prisma, userId)).data.map((bucket) => bucket.assignmentCount);

describe("the number of things in a bucket", () => {
  it("leaves out what is closed, in the list and after a change", async () => {
    // A closed task, a closed project and an open task are in it.
    expect(await counts(w.lena.id)).toEqual([1]);
    expect(await listAssignments(prisma, w.lena.id, { bucketId: w.bucketId })).toMatchObject({ data: [{ entityId: w.a.taskId }] });
    expect(await updateBucket(prisma, w.lena.id, w.bucketId, { name: "Ours" })).toMatchObject({ data: { assignmentCount: 1 } });
    await prisma.projectMember.create({ data: { projectId: w.b.projectId, userId: w.lena.id } });
    expect(await counts(w.lena.id)).toEqual([3]);
  });

  it("is every entry for somebody who sees all projects, as before", async () => {
    const { id: bucketId } = await prisma.bucket.create({ data: { userId: w.tarek.id, name: "Mine" } });
    for (const entityId of [w.a.taskId, w.b.taskId, w.b.deletedTaskId]) {
      await prisma.bucketAssignment.create({ data: { bucketId, userId: w.tarek.id, entityType: "TASK", entityId } });
    }
    expect(await counts(w.tarek.id)).toEqual([3]);
  });
});
