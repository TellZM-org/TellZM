/** Late runs on the dashboard: with "View Processes", or because the person holds a step of the run (spec 088). */
import { expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { listAtRiskProcesses } from "../dashboard.service.js";
import { getProjectAccess } from "../project-access/index.js";

it("shows late runs only to people who may view processes, and to those who hold a step their own", async () => {
  const w = await closedProjectWorld();
  const { workspaceId, tableId } = w;
  const form = await prisma.form.create({
    data: { workspaceId, slug: `f-${workspaceId}`, name: "Start", tableId, status: "published", fields: [], fieldMappings: [], createdById: w.olaf.id },
  });
  const nodes = [{ ref: "check", formId: form.id, label: "Check", ownerResolver: { type: "user", userId: w.olaf.id } }];
  const template = await prisma.formProcessTemplate.create({
    data: { workspaceId, name: "Purchase", status: "PUBLISHED", triggerFormId: form.id, triggerFormRef: "start", masterTableId: tableId, nodes, edges: [], createdById: w.olaf.id },
  });
  const lateRun = async (assigneeId: string) => {
    const record = await prisma.baseRecord.create({ data: { tableId, createdById: w.olaf.id, values: {} } });
    return (await prisma.formProcessInstance.create({
      data: {
        templateId: template.id, workspaceId, masterRecordId: record.id, triggeredById: w.olaf.id, status: "ACTIVE", activeNodeRefs: ["check"], completedNodes: [],
        nodeStates: [{ ref: "check", status: "active", assigneeId, currentRevision: 0, submissions: [] }], transitionLog: [], activeAssigneeIds: [assigneeId],
        triggeredAt: new Date(Date.now() - 86_400_000), slaDeadline: new Date(Date.now() - 3_600_000),
      },
    })).id;
  };
  await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_processes: "none" } } });
  const [ofOlaf, ofLena, ofGina] = [await lateRun(w.olaf.id), await lateRun(w.lena.id), await lateRun(w.gina.id)];
  const seen = async (person: { id: string }) =>
    (await listAtRiskProcesses(prisma, person.id, [await getProjectAccess(prisma, person.id, workspaceId)])).map((run) => run.instanceId).sort();
  expect(await seen(w.tarek)).toEqual([ofOlaf, ofLena, ofGina].sort());
  expect(await seen(w.lena)).toEqual([ofLena]);
  expect(await seen(w.gina)).toEqual([ofGina]);
});
