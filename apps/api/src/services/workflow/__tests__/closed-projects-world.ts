import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld } from "../../project-access/__tests__/world.js";
import type { RunRuleJob } from "../../../lib/workflow/runner.js";
import type { WorkflowEvent } from "../events.js";

// Workflows of a person who sees only their own projects (spec 086, R16): one project open to Lena, one closed to her.
// Olaf sees everything.

let counter = 0;
const next = (): string => `${(counter += 1)}-${Math.random().toString(36).slice(2, 8)}`;

export type ClosedProjectsWorld = Awaited<ReturnType<typeof closedProjectsWorld>>;

export async function closedProjectsWorld() {
  const w = await accessWorld();
  const lena = await w.person("Lena", { view: "own" });
  // Every right but the one this is about: what stops Lena is the project alone.
  const rights = {
    edit_tasks: "workspace",
    create_tasks: "workspace",
    create_projects: "workspace",
    manage_workflows: "workspace",
    manage_integrations: "workspace",
  };
  for (const [userId, view] of [[lena, "own"], [w.owner, "workspace"]] as const) {
    await prisma.workspaceRole.updateMany({
      where: { workspaceId: w.workspaceId, members: { some: { userId } } },
      data: { capabilities: { ...rights, view_projects: view } },
    });
  }
  const open = await w.project([lena], { name: "Open project" });
  const closed = await w.project([], { name: "ZZCLOSED project" });

  async function section(projectId: string, name: string): Promise<string> {
    return (await prisma.section.create({ data: { projectId, name, sortOrder: 1 } })).id;
  }

  async function workflow(
    ownerId: string,
    steps: Prisma.InputJsonObject[],
    over: { projectId?: string; trigger?: { type: string; config: Prisma.InputJsonObject }; name?: string } = {},
  ): Promise<{ workflowId: string; ruleId: string }> {
    const trigger = over.trigger ?? { type: "task.created", config: {} };
    const row = await prisma.workflow.create({
      data: {
        workspaceId: w.workspaceId,
        name: over.name ?? `Workflow ${next()}`,
        createdById: ownerId,
        ownerId,
        projectId: over.projectId ?? null,
        rules: {
          create: {
            trigger,
            triggerType: trigger.type,
            conditions: { match: "all", items: [] },
            steps,
            layout: {},
            isActive: true,
            runOnWorkflowChanges: false,
            schemaVersion: 2,
          },
        },
      },
      select: { id: true, rules: { select: { id: true } } },
    });
    return { workflowId: row.id, ruleId: row.rules[0]!.id };
  }

  function step(id: string, type: string, config: Prisma.InputJsonObject): Prisma.InputJsonObject {
    return { id, kind: "action", type, config, stopOnError: true };
  }

  function job(ruleId: string, event: Partial<WorkflowEvent> & Pick<WorkflowEvent, "item">): RunRuleJob {
    const eventId = `evt-${next()}`;
    return {
      ruleId,
      eventId,
      event: { eventId, type: "task.created", workspaceId: w.workspaceId, projectId: null, actorId: w.owner, data: {}, ...event },
    };
  }

  return { ...w, lena, open, closed, section, workflow, step, job };
}
