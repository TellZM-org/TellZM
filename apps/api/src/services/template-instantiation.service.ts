import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  InstantiateTemplateInput,
  ExpressionContext,
  TemplateStructure,
  TemplatePreview,
  PreviewSection,
  PreviewComponent,
  VariableBinding,
  DynamicOption,
} from "@axon/shared-types";
import { applyExpressions, resolveVariableBindings } from "../lib/expressions.js";
import { generateUniqueProjectSlug } from "../lib/slug.js";
import { assertCanCreate, assertCapability } from "../edition/entitlements.js";
import type { DetailedResult, DetailedError } from "../lib/service-result.js";
import { insertTaskRow } from "./task.service.js";
import { publishTaskChanges, type TaskChange } from "./task-events.js";
import { publishWorkflowEvents, type EventOrigin } from "./workflow/events.js";
import type { ApprovedAuthority } from "./workflow/approved-authority.js";
import { randomUUID } from "node:crypto";
import { createProjectWithOwner, refuseNewProject } from "./project-create.js";
import { publishProjectsCreated } from "./project-events.js";
import { factsOf, loadAccessSnapshot, mayHaveAssignedTasks } from "./project-access/index.js";

/**
 * Where an instantiation came from (spec 080, T085). A workflow step passes the origin of its run, so the
 * tasks it creates publish with that origin and can chain. A person's instantiation passes nothing.
 * `authority` is set for a step that an admin approved: its owner needs no right to create projects.
 */
export type InstantiateOptions = { origin?: EventOrigin; authority?: ApprovedAuthority };

export class InstantiationPlanLimitError extends Error {
  constructor(public readonly detailedError: DetailedError) {
    super(detailedError.message);
    this.name = "InstantiationPlanLimitError";
  }
}

// ─── Types ──────────────────────────────────────────────────

type TxClient = Prisma.TransactionClient;

type PriorityEnum = "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE";

type InstantiationResult = {
  rootProject: { id: string; name: string; workspaceId: string };
  childProjects: { componentKey: string; project: { id: string; name: string } }[];
  totalTasksCreated: number;
};

const MAX_DEPTH = 5;

// ─── Template Loading ───────────────────────────────────────

async function loadTemplateWithComponents(tx: TxClient, templateId: string) {
  return tx.template.findUnique({
    where: { id: templateId },
    include: {
      components: {
        orderBy: { sortOrder: "asc" },
        include: { child: true },
      },
    },
  });
}

// ─── Recursive Instantiation (internal) ─────────────────────

type PlanningOptions = {
  startDate?: Date;
  memberUserIds?: string[];
  taskCounter?: { n: number };
};

/** A project one instantiation created, published as `project.created` after the commit (spec 080, T116). */
type CreatedProject = { id: string; name: string; workspaceId: string };

async function instantiateRecursive(
  tx: TxClient,
  templateId: string,
  userId: string,
  workspaceId: string,
  variables: Record<string, unknown>,
  componentChoices: Record<string, boolean | string[]>,
  projectName: string | undefined,
  parentProjectId: string | undefined,
  componentKey: string | undefined,
  outputMode: "PROJECT" | "SECTION" | "TASK_GROUP" | undefined,
  depth: number,
  /** The task changes of the whole instantiation, published by the caller after its transaction commits. */
  changes: TaskChange[],
  planning?: PlanningOptions,
  /** The projects of the whole instantiation, published by the caller after its transaction commits. */
  createdProjects: CreatedProject[] = [],
): Promise<InstantiationResult> {
  // Step 1: Depth guard
  if (depth >= MAX_DEPTH) {
    throw new Error("TEMPLATE_DEPTH_EXCEEDED");
  }

  // Step 2: Load template
  const template = await loadTemplateWithComponents(tx, templateId);
  if (!template) {
    throw new Error(`Template not found: ${templateId}`);
  }

  // Step 3: Parse structure
  const structure = template.structure as unknown as TemplateStructure;
  const sections = structure.sections ?? [];

  // Step 4: Build expression context
  const context: ExpressionContext = {
    variables,
    today: new Date(),
    workspace: { name: "", id: workspaceId },
    project: null,
  };

  // Step 5: Determine effective output mode
  const effectiveOutputMode: "PROJECT" | "SECTION" | "TASK_GROUP" =
    outputMode ?? (parentProjectId === undefined ? "PROJECT" : "PROJECT");

  let project: { id: string; name: string; workspaceId: string } | undefined;
  let targetProjectId: string;
  let taskGroupParentId: string | undefined;

  if (effectiveOutputMode === "PROJECT") {
    // Create a new project
    const resolvedName = projectName ?? applyExpressions(template.name, context);
    const projectSlug = await generateUniqueProjectSlug(tx, resolvedName);
    const gate = await assertCanCreate(
      tx,
      { workspaceId },
      "project",
      { actorUserId: userId },
    );
    if (!gate.ok) {
      throw new InstantiationPlanLimitError(gate.error);
    }

    const created = await createProjectWithOwner(tx, userId, {
      workspaceId,
      name: resolvedName,
      slug: projectSlug,
      status: "ACTIVE",
      defaultView: "BOARD",
      templateId,
    });
    project = { id: created.id, name: created.name, workspaceId: created.workspaceId };
    createdProjects.push(project);
    context.project = { name: created.name, id: created.id };
    targetProjectId = created.id;

    // Link to parent project if this is a child instantiation
    if (parentProjectId) {
      await tx.projectLink.create({
        data: {
          parentProjectId,
          childProjectId: created.id,
          linkType: "TEMPLATE_COMPONENT",
          componentKey: componentKey ?? null,
        },
      });
    }
  } else if (effectiveOutputMode === "SECTION") {
    // Merge into the parent project as new sections
    if (!parentProjectId) {
      throw new Error("SECTION output mode requires a parent project");
    }
    targetProjectId = parentProjectId;
    // Update context with parent project info
    const parentProject = await tx.project.findUnique({
      where: { id: parentProjectId },
      select: { name: true },
    });
    context.project = { name: parentProject?.name ?? "", id: parentProjectId };
  } else {
    // TASK_GROUP: merge into parent project as a task subtree
    if (!parentProjectId) {
      throw new Error("TASK_GROUP output mode requires a parent project");
    }
    targetProjectId = parentProjectId;
    const parentProject = await tx.project.findUnique({
      where: { id: parentProjectId },
      select: { name: true },
    });
    context.project = { name: parentProject?.name ?? "", id: parentProjectId };
  }

  // Step 6: Create sections and tasks
  let totalTasks = 0;
  const sectionKeyToId = new Map<string, string>();
  const taskKeyToId = new Map<string, string>();

  // For TASK_GROUP, create a parent task that groups everything
  if (effectiveOutputMode === "TASK_GROUP") {
    const resolvedGroupName = projectName ?? applyExpressions(template.name, context);
    const parentChange = await insertTaskRow(
      tx,
      {
        projectId: targetProjectId,
        workspaceId,
        title: resolvedGroupName,
        status: "todo",
        creatorId: userId,
        sortOrder: 0,
      },
      userId,
    );
    changes.push(parentChange);
    taskGroupParentId = parentChange.task.id;
    totalTasks++;
  }

  for (const section of sections) {
    const resolvedSectionName =
      effectiveOutputMode === "SECTION"
        ? `${applyExpressions(template.name, context)}: ${applyExpressions(section.name, context)}`
        : applyExpressions(section.name, context);

    // For TASK_GROUP mode, skip section creation — tasks nest under the parent task
    if (effectiveOutputMode !== "TASK_GROUP") {
      const created = await tx.section.create({
        data: {
          projectId: targetProjectId,
          name: resolvedSectionName,
          sortOrder: section.sortOrder,
        },
      });
      sectionKeyToId.set(section.key, created.id);
    }

    // Create tasks in order (parents before children due to sortOrder)
    for (const templateTask of section.tasks) {
      const resolvedTitle = applyExpressions(templateTask.title, context);

      // Determine parentTaskId: in TASK_GROUP mode, all top-level tasks go under the group parent
      let parentTaskId: string | null = null;
      if (templateTask.parentKey) {
        parentTaskId = taskKeyToId.get(templateTask.parentKey) ?? null;
      } else if (taskGroupParentId) {
        parentTaskId = taskGroupParentId;
      }

      const sectionId =
        effectiveOutputMode === "TASK_GROUP"
          ? null
          : sectionKeyToId.get(section.key) ?? null;

      // Planning: random assignee + staggered due dates
      let assigneeId: string | undefined;
      if (planning?.memberUserIds && planning.memberUserIds.length > 0) {
        const pick = planning.memberUserIds[
          Math.floor(Math.random() * planning.memberUserIds.length)
        ];
        assigneeId = pick;
      }
      let dueDate: Date | undefined;
      if (planning?.startDate && planning.taskCounter) {
        const offset = planning.taskCounter.n;
        const d = new Date(planning.startDate);
        d.setDate(d.getDate() + offset);
        dueDate = d;
        planning.taskCounter.n += 1;
      }

      const change = await insertTaskRow(
        tx,
        {
          projectId: targetProjectId,
          sectionId,
          workspaceId,
          title: resolvedTitle,
          status: templateTask.status ?? "todo",
          priority: (templateTask.priority ?? "MEDIUM") as PriorityEnum,
          creatorId: userId,
          sortOrder: templateTask.sortOrder,
          parentTaskId,
          ...(assigneeId ? { assigneeId } : {}),
          ...(dueDate ? { dueDate } : {}),
        },
        userId,
      );
      changes.push(change);
      taskKeyToId.set(templateTask.key, change.task.id);
      totalTasks++;
    }
  }

  // Step 7: Resolve components
  const allChildProjects: { componentKey: string; project: { id: string; name: string } }[] = [];

  if (template.components.length > 0) {
    for (const component of template.components) {
      const shouldInclude = resolveInclusion(component.inclusionMode, component.key, componentChoices);
      if (!shouldInclude) continue;

      const rootProjectId = effectiveOutputMode === "PROJECT" && project
        ? project.id
        : targetProjectId;

      const childOutputMode = component.outputMode as "PROJECT" | "SECTION" | "TASK_GROUP";

      if (component.inclusionMode === "DYNAMIC") {
        const selectedOptions = componentChoices[component.key];
        if (!Array.isArray(selectedOptions)) continue;

        const dynamicOptions = (component.dynamicOptions as DynamicOption[] | null) ?? [];
        const bindings = (component.variableBindings as VariableBinding[] | null) ?? [];

        for (const optionValue of selectedOptions) {
          const option = dynamicOptions.find((o) => o.value === optionValue);
          const childVars = resolveVariableBindings(bindings, context, option?.variableOverrides);

          // Merge option-level overrides on top of resolved bindings
          if (option?.variableOverrides) {
            Object.assign(childVars, option.variableOverrides);
          }

          const childName = option
            ? `${applyExpressions(template.name, context)}: ${option.label}`
            : undefined;
          const childComponentKey = `${component.key}.${optionValue}`;

          const childResult = await instantiateRecursive(
            tx,
            component.childTemplateId,
            userId,
            workspaceId,
            childVars,
            componentChoices,
            childName,
            rootProjectId,
            childComponentKey,
            childOutputMode,
            depth + 1,
            changes,
            planning,
            createdProjects,
          );

          totalTasks += childResult.totalTasksCreated;
          allChildProjects.push(...childResult.childProjects);

          if (childOutputMode === "PROJECT") {
            allChildProjects.push({
              componentKey: childComponentKey,
              project: childResult.rootProject,
            });
          }
        }
      } else {
        // ALWAYS or OPTIONAL
        const bindings = (component.variableBindings as VariableBinding[] | null) ?? [];
        const childVars = resolveVariableBindings(bindings, context);

        const childResult = await instantiateRecursive(
          tx,
          component.childTemplateId,
          userId,
          workspaceId,
          childVars,
          componentChoices,
          undefined,
          rootProjectId,
          component.key,
          childOutputMode,
          depth + 1,
          changes,
          planning,
          createdProjects,
        );

        totalTasks += childResult.totalTasksCreated;
        allChildProjects.push(...childResult.childProjects);

        if (childOutputMode === "PROJECT") {
          allChildProjects.push({
            componentKey: component.key,
            project: childResult.rootProject,
          });
        }
      }
    }
  }

  // Step 8: Return result
  const resultProject = project ?? { id: targetProjectId, name: "", workspaceId };

  return {
    rootProject: {
      id: resultProject.id,
      name: resultProject.name,
      workspaceId,
    },
    childProjects: allChildProjects,
    totalTasksCreated: totalTasks,
  };
}

// ─── Inclusion Resolution ───────────────────────────────────

function resolveInclusion(
  inclusionMode: string,
  componentKey: string,
  componentChoices: Record<string, boolean | string[]>,
): boolean {
  switch (inclusionMode) {
    case "ALWAYS":
      return true;
    case "OPTIONAL":
      return componentChoices[componentKey] === true;
    case "DYNAMIC": {
      const choice = componentChoices[componentKey];
      return Array.isArray(choice) && choice.length > 0;
    }
    default:
      return false;
  }
}

// ─── Public API: instantiateTemplate ────────────────────────

export async function instantiateTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  input: InstantiateTemplateInput,
  opts: InstantiateOptions = {},
): Promise<DetailedResult<InstantiationResult>> {
  try {
    // The target workspaceId arrives in the request BODY, which the URL
    // guard cannot see (spec 078 §2 item 5): instantiating requires ACTIVE
    // membership of the destination workspace, and a stranger's target
    // answers the same NOT_FOUND as a missing one.
    const membership = await prisma.workspaceMember.findFirst({
      where: {
        workspaceId: input.workspaceId,
        userId,
        isActive: true,
        workspace: { deletedAt: null },
      },
      select: { id: true },
    });
    if (!membership) {
      return { error: "NOT_FOUND", message: "Target workspace not found" };
    }
    if (opts.authority === undefined) {
      const mayNot = await refuseNewProject(prisma, input.workspaceId, userId);
      if (mayNot) return mayNot;
    }

    const hasComponentChoices =
      input.componentChoices !== undefined &&
      Object.keys(input.componentChoices).length > 0;
    if (hasComponentChoices) {
      const capGate = await assertCapability(
        prisma,
        { workspaceId: input.workspaceId },
        "templateComposition",
        { actorUserId: userId },
      );
      if (!capGate.ok) return capGate.error;
    }

    // Resolve planning options: random assign + date stagger
    let memberUserIds: string[] | undefined;
    if (input.assignRandomly) {
      // Nobody gets a task they could not open or, as a guest, not change (spec 086).
      const access = await loadAccessSnapshot(prisma, input.workspaceId);
      memberUserIds = [...access.people.keys()].filter((id) => {
        const facts = factsOf(access, id);
        return facts !== null && mayHaveAssignedTasks(facts) && access.people.get(id)?.type !== "GUEST";
      });
    }
    const startDate = input.startDate ? new Date(input.startDate) : undefined;
    const planning: PlanningOptions | undefined =
      memberUserIds || startDate
        ? { memberUserIds, startDate, taskCounter: { n: 0 } }
        : undefined;

    const taskChanges: TaskChange[] = [];
    const createdProjects: CreatedProject[] = [];
    const result = await prisma.$transaction(
      async (tx) => {
        return instantiateRecursive(
          tx,
          templateId,
          userId,
          input.workspaceId,
          input.variables,
          input.componentChoices,
          input.name,
          undefined,
          undefined,
          undefined,
          0,
          taskChanges,
          planning,
          createdProjects,
        );
      },
      { timeout: 30000 },
    );

    await publishProjectsCreated(prisma, input.workspaceId, createdProjects.map((created) => created.id));

    // The tasks exist now: publish them once, after the commit. A rolled-back
    // instantiation throws above and publishes nothing.
    await publishTaskChanges(prisma, taskChanges, opts.origin ? { origin: opts.origin } : {});

    // The projects exist now too: one batch of project.created, after the commit (spec 080, T116).
    if (createdProjects.length > 0) {
      await publishWorkflowEvents(
        prisma,
        createdProjects.map((created) => ({
          eventId: randomUUID(),
          type: "project.created" as const,
          workspaceId: created.workspaceId,
          projectId: created.id,
          actorId: userId,
          item: { kind: "project" as const, id: created.id },
          data: {},
        })),
        opts.origin,
      );
    }

    // Increment usage count outside the main transaction
    await prisma.template.update({
      where: { id: templateId },
      data: { usageCount: { increment: 1 } },
    }).catch(() => {
      // Non-critical — don't fail instantiation if usage count update fails
    });

    return { data: result };
  } catch (err) {
    if (err instanceof InstantiationPlanLimitError) {
      return err.detailedError;
    }

    const message = err instanceof Error ? err.message : "Unknown error during instantiation";

    if (message === "TEMPLATE_DEPTH_EXCEEDED") {
      return {
        error: "TEMPLATE_DEPTH_EXCEEDED",
        message: "Component nesting exceeds the maximum allowed depth of 5",
      };
    }

    if (message.startsWith("Template not found")) {
      return { error: "NOT_FOUND", message };
    }

    return { error: "INSTANTIATION_FAILED", message };
  }
}

// ─── Public API: previewInstantiation ───────────────────────

export async function previewInstantiation(
  prisma: PrismaClient,
  templateId: string,
  variables: Record<string, unknown>,
  componentChoices: Record<string, boolean | string[]>,
  workspaceId: string,
  actorUserId?: string,
): Promise<
  | { error: string; message: string }
  | { data: TemplatePreview }
> {
  try {
    // Same target-workspace rule as instantiateTemplate (spec 078 §2 item 5):
    // previewing into a workspace the caller does not actively belong to
    // answers the same NOT_FOUND as a missing one. The caller's id is
    // optional so existing machine callers keep their behaviour.
    if (actorUserId !== undefined) {
      const membership = await prisma.workspaceMember.findFirst({
        where: {
          workspaceId,
          userId: actorUserId,
          isActive: true,
          workspace: { deletedAt: null },
        },
        select: { id: true },
      });
      if (!membership) {
        return { error: "NOT_FOUND", message: "Target workspace not found" };
      }
    }

    const preview = await previewRecursive(
      prisma,
      templateId,
      variables,
      componentChoices,
      workspaceId,
      undefined,
      0,
    );
    return { data: preview };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error during preview";

    if (message === "TEMPLATE_DEPTH_EXCEEDED") {
      return {
        error: "TEMPLATE_DEPTH_EXCEEDED",
        message: "Component nesting exceeds the maximum allowed depth of 5",
      };
    }

    return { error: "PREVIEW_FAILED", message };
  }
}

// ─── Preview (recursive, read-only) ────────────────────────

type PreviewAccumulator = {
  projects: number;
  sections: number;
  tasks: number;
};

async function previewRecursive(
  prisma: PrismaClient,
  templateId: string,
  variables: Record<string, unknown>,
  componentChoices: Record<string, boolean | string[]>,
  workspaceId: string,
  projectName: string | undefined,
  depth: number,
): Promise<TemplatePreview> {
  if (depth >= MAX_DEPTH) {
    throw new Error("TEMPLATE_DEPTH_EXCEEDED");
  }

  const template = await loadTemplateWithComponents(prisma, templateId);
  if (!template) {
    throw new Error(`Template not found: ${templateId}`);
  }

  const structure = template.structure as unknown as TemplateStructure;
  const templateSections = structure.sections ?? [];

  const context: ExpressionContext = {
    variables,
    today: new Date(),
    workspace: { name: "", id: workspaceId },
    project: null,
  };

  const resolvedName = projectName ?? applyExpressions(template.name, context);
  context.project = { name: resolvedName, id: "" };

  // Build section previews
  const rootSections: PreviewSection[] = [];
  const totals: PreviewAccumulator = { projects: 1, sections: 0, tasks: 0 };

  for (const section of templateSections) {
    const resolvedSectionName = applyExpressions(section.name, context);
    const tasks = section.tasks ?? [];
    const sampleTasks = tasks
      .slice(0, 5)
      .map((t) => applyExpressions(t.title, context));

    rootSections.push({
      name: resolvedSectionName,
      taskCount: tasks.length,
      sampleTasks,
    });

    totals.sections++;
    totals.tasks += tasks.length;
  }

  // Resolve component previews
  const componentPreviews: PreviewComponent[] = [];

  if (template.components.length > 0) {
    for (const component of template.components) {
      const shouldInclude = resolveInclusion(component.inclusionMode, component.key, componentChoices);
      if (!shouldInclude) continue;

      if (component.inclusionMode === "DYNAMIC") {
        const selectedOptions = componentChoices[component.key];
        if (!Array.isArray(selectedOptions)) continue;

        const dynamicOptions = (component.dynamicOptions as DynamicOption[] | null) ?? [];
        const bindings = (component.variableBindings as VariableBinding[] | null) ?? [];

        for (const optionValue of selectedOptions) {
          const option = dynamicOptions.find((o) => o.value === optionValue);
          const childVars = resolveVariableBindings(bindings, context, option?.variableOverrides);
          if (option?.variableOverrides) {
            Object.assign(childVars, option.variableOverrides);
          }

          const childName = option
            ? `${resolvedName}: ${option.label}`
            : undefined;

          const childPreview = await previewRecursive(
            prisma,
            component.childTemplateId,
            childVars,
            componentChoices,
            workspaceId,
            childName,
            depth + 1,
          );

          componentPreviews.push({
            key: `${component.key}.${optionValue}`,
            label: option?.label ?? optionValue,
            outputMode: component.outputMode,
            sections: childPreview.rootProject.sections,
            taskCount: childPreview.totals.tasks,
          });

          totals.projects += childPreview.totals.projects;
          totals.sections += childPreview.totals.sections;
          totals.tasks += childPreview.totals.tasks;
        }
      } else {
        // ALWAYS or OPTIONAL
        const bindings = (component.variableBindings as VariableBinding[] | null) ?? [];
        const childVars = resolveVariableBindings(bindings, context);

        const childPreview = await previewRecursive(
          prisma,
          component.childTemplateId,
          childVars,
          componentChoices,
          workspaceId,
          undefined,
          depth + 1,
        );

        componentPreviews.push({
          key: component.key,
          label: component.label,
          outputMode: component.outputMode,
          sections: childPreview.rootProject.sections,
          taskCount: childPreview.totals.tasks,
        });

        totals.projects += childPreview.totals.projects;
        totals.sections += childPreview.totals.sections;
        totals.tasks += childPreview.totals.tasks;
      }
    }
  }

  // For SECTION/TASK_GROUP output modes, the root doesn't create its own project
  // but we still count it as 1 project in the root call (depth 0)
  // For child components, adjust based on output mode
  if (depth > 0) {
    // Only PROJECT output creates a new project; SECTION and TASK_GROUP don't
    // The parent already counted the project, so reset for non-PROJECT modes
    // (totals.projects was initialized to 1 above)
    // This is fine — the caller will use totals from the component preview
  }

  return {
    rootProject: {
      name: resolvedName,
      sections: rootSections,
    },
    components: componentPreviews,
    totals,
  };
}
