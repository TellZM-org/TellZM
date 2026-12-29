import type { Prisma, PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, type FieldValue } from "@axon/shared-types";
import { refuseWithoutRight } from "../administrators.js";
import { createRecord } from "../base/base-record.service.js";
import { tableOpens } from "../base/table-access.js";
import { hasCapability } from "../permission-resolver.service.js";
import { openProject } from "../project-access/index.js";
import { refuseStrongerPerson } from "../role-limits.js";
import { insertTaskRow } from "../task.service.js";
import { publishTaskChanges, type TaskChange } from "../task-events.js";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import { bumpContentVersion } from "./page-block-row.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import { countSeatCapAdds, scheduleSeatSync } from "../../edition/entitlements.js";
import { updateBlockRaw } from "./page-block.service.js";
import { publishMemberJoined, type MemberJoin } from "../workflow/member-events.js";
import { createProjectWithOwner, refuseNewProject } from "../project-create.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";
import type { WorkflowEvent } from "../workflow/events.js";
import { activeWorkspaceMemberIds } from "../workspace-membership.service.js";

function resolveConfigPlaceholders(
  config: Record<string, unknown>,
  variableValues: Record<string, unknown>,
): Record<string, unknown> {
  const resolve = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(/\{\{(\w+)\}\}/g, (_, key) => {
        const v = variableValues[key];
        return v !== undefined && v !== null ? String(v) : "";
      });
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (value !== null && typeof value === "object") {
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        result[k] = resolve(v);
      }
      return result;
    }
    return value;
  };
  return resolve(config) as Record<string, unknown>;
}

/** `code` tells a step that the person may not do from one that failed. */
type ActionResult = { type: string; status: string; output?: unknown; error?: string; code?: "FORBIDDEN"; outputKey?: string };

/**
 * Creates the task rows of one action and publishes them. Each row is its own insert, so each
 * returns its change. Without a list from the caller they are published now. With one (the
 * caller runs inside its own transaction) they go on the list, and the caller publishes after
 * its commit.
 */
async function createTaskRows(
  prisma: PrismaClient,
  rows: Prisma.TaskUncheckedCreateInput[],
  userId: string,
  taskChanges?: TaskChange[],
): Promise<void> {
  const batch: TaskChange[] = [];
  for (const row of rows) batch.push(await insertTaskRow(prisma, row, userId));
  if (taskChanges) taskChanges.push(...batch);
  else await publishTaskChanges(prisma, batch);
}

/**
 * Why a task target is refused, or null. The project id and the section ids come from the
 * action config after variable substitution, so they prove nothing: the project must be a live
 * project of THIS page's workspace in which the person may create tasks (spec 088; for a
 * schedule, the person who made it), and each section a section of that project. A closed project
 * answers like one of another workspace.
 */
async function taskTargetRefusal(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  projectId: string | undefined,
  sectionIds: (string | undefined)[],
): Promise<Pick<ActionResult, "error" | "code"> | null> {
  const missing = { error: "create_tasks: the project is not in this workspace" };
  if (!projectId) return missing;
  const opened = await openProject(prisma, projectId, userId, "create_tasks");
  if ("error" in opened) return opened.error === "FORBIDDEN" ? { error: opened.message, code: "FORBIDDEN" } : missing;
  if (opened.project.workspaceId !== workspaceId) return missing;
  for (const sectionId of new Set(sectionIds)) {
    if (!sectionId) continue;
    const section = await prisma.section.findFirst({
      where: { id: sectionId, projectId },
      select: { id: true },
    });
    if (!section) return { error: "create_tasks: a section is not in the project" };
  }
  return null;
}

/**
 * Does the steps of a template for the person who uses it. Each step asks the right for what it makes (spec 088): a
 * refused one makes nothing and says why, the others go on.
 */
export async function executeTemplateActions(
  prisma: PrismaClient | any,
  actions: { type: string; config: Record<string, unknown>; order: number; outputKey?: string }[],
  variableValues: Record<string, unknown>,
  userId: string,
  workspaceId: string,
  pageId?: string,
  /** The task changes this run makes; see createTaskRows. */
  taskChanges?: TaskChange[],
  /** Takes the events of new records; the caller publishes them after its commit. */
  recordEvents?: WorkflowEvent[],
): Promise<ActionResult[]> {
  const sorted = [...actions].sort((a, b) => a.order - b.order);
  const results: ActionResult[] = [];
  const outputMap: Record<string, string> = {};

  for (const action of sorted) {
    const config = resolveConfigPlaceholders(action.config, variableValues);
    const refuse = (message: string) =>
      results.push({ type: action.type, status: "error", code: "FORBIDDEN", error: message, ...(action.outputKey && { outputKey: action.outputKey }) });

    try {
      switch (action.type) {
        case "create_project": {
          const name = config.name as string;
          const sections = (config.sections ?? []) as string[];
          const tasks = (config.tasks ?? []) as { title: string; section: string; description?: string; priority?: string; dueOffsetDays?: number }[];

          const mayNot = await refuseNewProject(prisma, workspaceId, userId);
          if (mayNot) {
            refuse(mayNot.message);
            break;
          }
          const gate = await assertCanCreate(prisma, { workspaceId }, "project", { actorUserId: userId });
          if (!gate.ok) {
            results.push({
              type: action.type,
              status: "error",
              error: gate.error.message,
              outputKey: action.outputKey,
            });
            break;
          }

          const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + Date.now().toString(36);

          const project = await createProjectWithOwner(prisma, userId, { workspaceId, name, slug });

          if (sections.length > 0) {
            await prisma.section.createMany({ data: sections.map((s: string, i: number) => ({ projectId: project.id, name: s, sortOrder: i })) });
          }

          const createdSections = await prisma.section.findMany({ where: { projectId: project.id }, select: { id: true, name: true } });
          const sectionMap = new Map(createdSections.map((s: any) => [s.name, s.id]));

          const now = new Date();
          const taskRows = tasks.map((t, i: number) => ({
            projectId: project.id, workspaceId, title: t.title,
            description: t.description ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t.description }] }] } : undefined,
            priority: t.priority ?? "MEDIUM", status: "todo",
            sectionId: sectionMap.get(t.section) ?? null,
            dueDate: t.dueOffsetDays ? new Date(now.getTime() + t.dueOffsetDays * 86400000) : undefined,
            creatorId: userId, sortOrder: i,
          }));
          await createTaskRows(prisma, taskRows as Prisma.TaskUncheckedCreateInput[], userId, taskChanges);

          if (action.outputKey) outputMap[action.outputKey] = project.id;
          results.push({ type: action.type, status: "ok", output: { projectId: project.id }, outputKey: action.outputKey });
          break;
        }

        case "create_table": {
          const name = config.name as string;
          const fields = (config.fields ?? []) as { name: string; type: string; options?: string[] }[];
          const seedRecords = (config.seedRecords ?? []) as Record<string, unknown>[];

          const tableGate = await assertCanCreate(prisma, { workspaceId }, "table", {
            actorUserId: userId,
          });
          if (!tableGate.ok) {
            results.push({
              type: action.type,
              status: "error",
              error: tableGate.error.message,
              outputKey: action.outputKey,
            });
            break;
          }

          const table = await prisma.baseTable.create({
            data: { workspaceId, name, createdById: userId },
          });

          for (let i = 0; i < fields.length; i++) {
            const f = fields[i]!;
            await prisma.baseField.create({
              data: {
                tableId: table.id,
                name: f.name,
                type: f.type ?? "text",
                position: i,
                config: f.options ? { options: f.options } : {},
              },
            });
          }

          const createdFields = await prisma.baseField.findMany({ where: { tableId: table.id }, select: { id: true, name: true } });
          const fieldMap = new Map<string, string>(createdFields.map((f: any) => [f.name as string, f.id as string]));

          for (const rec of seedRecords) {
            const values: Record<string, unknown> = {};
            for (const [key, val] of Object.entries(rec)) {
              const fieldId = fieldMap.get(key);
              if (fieldId) values[fieldId] = val;
            }
            await prisma.baseRecord.create({
              data: { tableId: table.id, values, createdById: userId },
            });
          }

          if (action.outputKey) outputMap[action.outputKey] = table.id;
          results.push({ type: action.type, status: "ok", output: { tableId: table.id, fieldCount: fields.length, recordCount: seedRecords.length }, outputKey: action.outputKey });
          break;
        }

        case "create_routine": {
          const name = config.name as string;
          const frequency = (config.frequency as string) ?? "WEEKLY";
          const tasks = (config.tasks ?? []) as { title: string; taskType?: string; description?: string }[];
          const participantIds = [...new Set((config.participantIds ?? []) as string[])];

          if (await refuseWithoutRight(prisma, { workspaceId, userId }, "create_routines")) {
            refuse("Your role does not include creating routines.");
            break;
          }
          const active = await activeWorkspaceMemberIds(prisma, workspaceId, participantIds);

          const routine = await prisma.routine.create({
            data: {
              workspaceId, creatorId: userId, name,
              frequency: frequency.toUpperCase(),
              isActive: true,
              startDate: new Date(),
              timezone: (config.timezone as string) ?? "Asia/Riyadh",
            },
          });

          for (let i = 0; i < tasks.length; i++) {
            const t = tasks[i]!;
            await prisma.routineTask.create({
              data: {
                routineId: routine.id,
                title: t.title,
                description: t.description ?? null,
                taskType: (t.taskType as string) ?? "CONFIRMATION",
                sortOrder: i,
              },
            });
          }

          await prisma.routineParticipant.createMany({
            data: [
              { routineId: routine.id, userId, role: "OWNER" },
              ...[...active].filter((uid) => uid !== userId).map((uid) => ({ routineId: routine.id, userId: uid, role: "MEMBER" })),
            ],
          });
          const leftOut = participantIds.length - active.size;

          if (action.outputKey) outputMap[action.outputKey] = routine.id;
          results.push({ type: action.type, status: "ok", output: { routineId: routine.id, taskCount: tasks.length, ...(leftOut > 0 && { leftOut }) }, outputKey: action.outputKey });
          break;
        }

        case "create_records": {
          const tableId = config.tableId as string;
          // The table id comes from the config after variable substitution: it must be a live
          // table of this page's workspace, or no record is written.
          const table = tableId
            ? await prisma.baseTable.findFirst({ where: { id: tableId, workspaceId, deletedAt: null }, select: { id: true } })
            : null;
          if (!table) {
            results.push({ type: action.type, status: "error", error: "create_records: the table is not in this workspace" });
            break;
          }
          const records = (config.records ?? []) as { values: Record<string, unknown> }[];
          // The space of the table decides, for whoever uses the template or made the schedule (spec 088).
          if (!(await tableOpens(prisma, userId, tableId)) || (await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" })) !== null) {
            refuse("You need the contributor role in this space to do this");
            break;
          }
          const recordIds: string[] = [];
          let failure: string | null = null;
          for (const rec of records) {
            const created = await createRecord(prisma, {
              tableId,
              values: rec.values as Record<string, FieldValue>,
              createdById: userId,
              ...(recordEvents ? { collect: recordEvents } : {}),
            });
            if ("error" in created) {
              failure = created.message;
              break;
            }
            recordIds.push(created.data.id);
          }
          if (failure === null) results.push({ type: action.type, status: "ok", output: { recordIds } });
          else results.push({ type: action.type, status: "error", error: `create_records: ${failure}`, output: { recordIds } });
          break;
        }

        case "create_tasks": {
          const projectId = config.projectId as string;
          const tasks = (config.tasks ?? []) as { title: string; description?: string; priority?: string; sectionId?: string }[];
          const refusal = await taskTargetRefusal(prisma, workspaceId, userId, projectId, tasks.map((t) => t.sectionId));
          if (refusal) {
            results.push({ type: action.type, status: "error", ...refusal });
            break;
          }
          const taskRows = tasks.map((t, i: number) => ({
            projectId, workspaceId, title: t.title,
            description: t.description ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t.description }] }] } : undefined,
            priority: t.priority ?? "MEDIUM", status: "todo", sectionId: t.sectionId ?? null, creatorId: userId, sortOrder: i,
          }));
          await createTaskRows(prisma, taskRows as Prisma.TaskUncheckedCreateInput[], userId, taskChanges);
          results.push({ type: action.type, status: "ok", output: { taskCount: taskRows.length } });
          break;
        }

        case "bind_embeds": {
          if (!pageId) { results.push({ type: action.type, status: "skipped", error: "No page ID available" }); break; }
          const bindings = (config.bindings ?? []) as { blockPosition: number; sourceKey: string; sourceType?: string }[];
          const resolvable = bindings.filter((binding) => Boolean(outputMap[binding.sourceKey]));

          // One transaction (the caller's when it passed one): the page lock first,
          // then the embeds' props are read under it and written back, so a
          // concurrent props change is not overwritten with a stale copy.
          const bindAll = async (tx: Prisma.TransactionClient): Promise<number> => {
            await bumpContentVersion(tx, pageId);
            const blocks = await tx.pageBlock.findMany({
              where: { pageId, type: "embed" },
              orderBy: BLOCK_LOAD_ORDER,
            });
            let done = 0;
            for (const binding of resolvable) {
              const resolvedId = outputMap[binding.sourceKey];
              const block = blocks.find((b) => Math.round(b.position) === binding.blockPosition) ?? blocks[done];
              if (!block) continue;

              const props = (block.props as Record<string, unknown>) ?? {};
              const viewConfig = (props.viewConfig as Record<string, unknown>) ?? {};

              // Props only: the stored content is not rebuilt. One version bump for
              // the page, however many bindings there are.
              await updateBlockRaw(
                tx,
                block.id,
                {
                  props: {
                    ...props,
                    sourceId: resolvedId,
                    sourceType: binding.sourceType ?? props.sourceType ?? "base_table",
                    viewConfig,
                  },
                },
                { bump: false },
              );
              done++;
            }
            return done;
          };
          const bound =
            resolvable.length === 0
              ? 0
              : typeof prisma.$transaction === "function"
                ? await prisma.$transaction(bindAll)
                : await bindAll(prisma);

          results.push({ type: action.type, status: "ok", output: { bound } });
          break;
        }

        case "add_members": {
          const userIds = [...new Set((config.userIds ?? []) as string[])];
          const workspace = await prisma.workspace.findUnique({
            where: { id: workspaceId },
            select: { companyId: true, isDemoSandbox: true, isPersonal: true },
          });
          const companyId = workspace?.companyId;
          const toAdd: string[] = [];
          for (const uid of userIds) {
            const existing = await prisma.workspaceMember.findFirst({ where: { workspaceId, userId: uid } });
            if (!existing) {
              toAdd.push(uid);
            }
          }
          if (
            toAdd.length > 0 &&
            !(await hasCapability(prisma, userId, workspaceId, "invite_members")) &&
            !(await hasCapability(prisma, userId, workspaceId, "manage_members"))
          ) {
            refuse("You may not add people to this workspace");
            break;
          }
          if (toAdd.length > 0 && workspace?.isPersonal === true) {
            refuse("Cannot add members to personal workspace");
            break;
          }
          // Demo accounts stay in their own sandbox, and a sandbox takes no one
          // else: the expired-demo cleanup must only ever find demo workspaces.
          if (toAdd.length > 0) {
            const refusal =
              workspace?.isDemoSandbox === true
                ? "Members cannot be added to a demo workspace"
                : (await prisma.user.count({ where: { id: { in: toAdd }, isDemoUser: true } })) > 0
                  ? "Demo accounts cannot be added to a workspace"
                  : null;
            if (refusal) {
              results.push({ type: action.type, status: "error", error: refusal, outputKey: action.outputKey });
              break;
            }
          }
          // Nobody from outside becomes a member without being asked: that is what an invitation is for.
          const colleagues = await prisma.companyMember.count({ where: { company: { workspaces: { some: { id: workspaceId } } }, userId: { in: toAdd }, isActive: true, inviteTokenHash: null } });
          if (colleagues < toAdd.length) {
            refuse("Some people are not in this company. Invite them instead.");
            break;
          }
          if (companyId && toAdd.length > 0) {
            const adding = await countSeatCapAdds(prisma, companyId, { addUserIds: toAdd });
            if (adding > 0) {
              const gate = await assertCanCreate(prisma, { companyId }, "seat", {
                adding,
                actorUserId: userId,
              });
              if (!gate.ok) {
                results.push({
                  type: action.type,
                  status: "error",
                  error: gate.error.message,
                  outputKey: action.outputKey,
                });
                break;
              }
            }
          }
          let addedCount = 0;
          const joins: MemberJoin[] = [];
          const memberRole = await prisma.workspaceRole.findFirst({
            where: { workspaceId, isBuiltIn: true, name: BUILT_IN_ROLE_DEFAULTS.MEMBER.name },
            select: { id: true },
          });
          let tooWide: Awaited<ReturnType<typeof refuseStrongerPerson>> = null;
          for (const uid of toAdd) {
            tooWide ??= await refuseStrongerPerson(prisma, { workspaceId, actorId: userId }, { role: "MEMBER", roleId: null, userId: uid });
          }
          if (tooWide) {
            refuse(tooWide.message);
            break;
          }
          for (const uid of toAdd) {
            const member = await prisma.workspaceMember.create({ data: { workspaceId, userId: uid, roleId: memberRole?.id } });
            joins.push({ memberId: member.id, workspaceId, userId: uid, actorId: userId });
            addedCount++;
          }
          // Spec 080 (T116): a direct add is a join; the person who ran the template is the actor.
          await publishMemberJoined(prisma, joins);
          if (companyId && addedCount > 0) {
            await scheduleSeatSync(companyId);
          }
          results.push({ type: action.type, status: "ok", output: { addedCount } });
          break;
        }

        case "schedule_routine": {
          results.push({ type: action.type, status: "skipped", error: "Use create_routine instead" });
          break;
        }

        default:
          results.push({ type: action.type, status: "error", error: "Unknown action type" });
      }
    } catch (err) {
      results.push({ type: action.type, status: "error", error: err instanceof Error ? err.message : "Unknown error" });
    }
  }

  return results;
}
