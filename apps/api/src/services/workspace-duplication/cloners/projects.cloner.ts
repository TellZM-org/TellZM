import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";
import { createProjectWithOwner } from "../../project-create.js";

// Project + Section. With "with_content" also clones Task + ChecklistItem.
// Cross-entity links (CrossEntityLink) deferred to cross_links.cloner
// Stage 3.
const mod: ClonerModule = {
  name: "projects",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.projects === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const projects = await t.project.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
      include: { sections: true },
    });
    for (const p of projects) {
      // Generate a fresh slug to avoid collisions with the source workspace
      // (Project.slug is globally @unique).
      const newSlug = `${p.slug}-${Math.random().toString(36).slice(2, 8)}`;
      const created = await createProjectWithOwner(t, req.actorId, {
        workspaceId: newWorkspaceId,
        name: p.name,
        slug: newSlug,
        description: p.description,
        color: p.color,
        icon: p.icon,
        status: p.status,
        defaultView: p.defaultView,
        startDate: p.startDate,
        endDate: p.endDate,
      });
      registry.set(p.id, created.id);

      // Sections
      const sectionIdMap = new Map<string, string>();
      for (const s of p.sections) {
        const newSection = await t.section.create({
          data: {
            projectId: created.id,
            name: s.name,
            sortOrder: s.sortOrder,
            color: s.color,
          },
        });
        sectionIdMap.set(s.id, newSection.id);
        registry.set(s.id, newSection.id);
      }

      // Tasks (only with content)
      if (req.entities.projects === "with_content") {
        const tasks = await t.task.findMany({
          where: { projectId: p.id, deletedAt: null },
        });
        const taskIdMap = new Map<string, string>();
        // Two passes: first create all tasks (parentTaskId = null), then
        // wire up parent links via the map.
        for (const task of tasks) {
          const newTask = await t.task.create({
            data: {
              workspaceId: newWorkspaceId,
              projectId: created.id,
              sectionId: task.sectionId ? sectionIdMap.get(task.sectionId) ?? null : null,
              title: task.title,
              description: (task.description ?? undefined) as Prisma.InputJsonValue | undefined,
              status: task.status,
              priority: task.priority,
              dueDate: task.dueDate,
              startDate: task.startDate,
              assigneeId: task.assigneeId,
              creatorId: task.creatorId,
              sortOrder: task.sortOrder,
            },
          });
          taskIdMap.set(task.id, newTask.id);
          registry.set(task.id, newTask.id);
        }
        // Parent links
        for (const task of tasks) {
          if (!task.parentTaskId) continue;
          const newId = taskIdMap.get(task.id);
          const newParentId = taskIdMap.get(task.parentTaskId);
          if (!newId || !newParentId) continue;
          await t.task.update({
            where: { id: newId },
            data: { parentTaskId: newParentId },
          });
        }
      }
    }
  },
};
cloners.push(mod);
export default mod;
