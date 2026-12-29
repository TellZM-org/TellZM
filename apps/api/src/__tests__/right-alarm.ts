import { subscribe } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { afterEach } from "vitest";
import { rightAlarm } from "../lib/right-asked.js";

// Net 3 of spec 088 (contracts/task-rights.md). In every test of the API: whoever changes a task, a project, a section or
// what hangs on them during a request or an assistant call must have asked a right for it before. Rows that a test makes
// for itself come from outside a request and do not count.

const TASK = ["create_tasks", "edit_tasks", "delete_tasks"];
const PROJECT = ["create_projects", "edit_projects", "delete_projects"];

/** Which question fits a write of these rows. One of them is enough: which one it has to be is for the tests of the place. */
const FITS: Record<string, readonly string[]> = {
  // Changing sections moves tasks, making or deleting a project takes them along.
  Task: [...TASK, "manage_sections", "create_projects", "delete_projects"],
  // A section in the bin takes its tasks and what hangs on them along.
  ChecklistItem: [...TASK, "manage_sections", "create_projects", "delete_projects"],
  // Deleting a field takes its values along.
  CustomFieldValue: [...TASK, "edit_projects", "create_projects"],
  TaskTag: [...TASK, "create_projects"],
  TaskLink: [...TASK, "create_projects"],
  RecurringRule: TASK,
  Attachment: [...TASK, "manage_sections", "take_part", "delete_projects"],
  TaskWatcher: [...TASK, "take_part"],
  Section: ["manage_sections", "create_projects", "delete_projects"],
  Project: PROJECT,
  CustomField: ["edit_projects", "create_projects"],
  ProjectView: ["edit_projects", "create_projects"],
};

/** A write that needs no right: where, which rows, why. */
export const NO_RIGHT_NEEDED: readonly { where: RegExp; rows: readonly string[]; why: string }[] = [
  { where: /^(POST|DELETE) \/tasks\/:taskId\/watchers/, rows: ["TaskWatcher"], why: "everybody follows for themselves; for somebody else the service asks edit_tasks" },
  { where: / \/tasks\/:taskId\/checklist\/:itemId\/flag$|^tool (un)?flag_checklist_item$/, rows: ["ChecklistItem"], why: "a hint about a step is taking part, like a comment" },
  { where: /^PATCH \/tasks\/:taskId$|^POST \/tasks\/(bulk|:taskId\/reopen)$|^tool (update_task|log_task_error)$/, rows: ["Project"], why: "the date on which the last task of a process was done, no field of the project" },
  {
    where: /^POST \/demo\/sandbox$|^POST \/admin\/users\/:userId\/archive$/,
    rows: ["Project", "Section", "Task", "ChecklistItem", "TaskTag"],
    why: "no person of a workspace acts: the visitor gets a copy of the demo, or an admin of the platform closes an account",
  },
  {
    where: /^(POST|DELETE) .*\/process-templates(\/:id)?$|^tool (create|delete)_process_template$/,
    rows: ["Project"],
    why: "only the mark that the project belongs to a process; \"Manage Processes\" is asked",
  },
  {
    where: /^POST \/form-process-templates\/:templateId\/trigger$|^tool trigger_form_process$/,
    rows: ["Project", "Section", "Task"],
    why: "what the process makes was decided by the person who built it; who starts it needs \"Trigger Processes\"",
  },
  {
    where: /^POST \/forms\/:formId\/submit$|^tool submissions_submit$/,
    rows: ["Task"],
    why: "the action of the form makes it, and whoever saved the action was asked; who fills in the form needs \"Submit Forms\"",
  },
  { where: /space_entry_media$|\/spaces\/:spaceId\//, rows: ["Attachment"], why: "files of a space entry follow the role in the space" },
  { where: /^POST \/workspaces\/:workspaceId\/move$/, rows: ["Project"], why: "whoever administers both companies moves the workspace; only the company of its projects is written" },
  { where: /^DELETE \/attachments\/:attachmentId$/, rows: ["Attachment"], why: "a file of no task: its uploader, the owner and admins delete it; for a file of a task the service asks edit_tasks" },
  { where: /^POST \/admin\/users\/:userId\/archive$/, rows: ["Task", "ChecklistItem", "Section"], why: "an administrator of the installation passes on the work of the archived person; no role of a workspace" },
];

const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "upsert", "delete", "deleteMany"]);
const report = process.env["RIGHT_ALARM_REPORT"];
let found = new Set<string>();

export function startRightAlarm(prisma: PrismaClient): void {
  rightAlarm.listen();
  subscribe("fastify.initialization", (message) => {
    const { fastify } = message as { fastify: FastifyInstance };
    fastify.addHook("onRequest", (request, _reply, done) => {
      rightAlarm.run(`${request.method} ${request.routeOptions.url ?? request.url}`, done);
    });
  });
  prisma.$use(async (params, next) => {
    const fits = params.model === undefined ? undefined : FITS[params.model];
    const running = fits === undefined || !WRITES.has(params.action) ? undefined : rightAlarm.current();
    if (running !== undefined && !fits!.some((right) => running.asked.has(right))) {
      const known = NO_RIGHT_NEEDED.some(({ where, rows }) => where.test(running.label) && rows.includes(params.model!));
      if (!known) found.add(`${running.label} writes ${params.model} (${params.action}); asked: ${[...running.asked].sort().join(", ") || "nothing"}`);
    }
    return next(params);
  });
  afterEach(() => {
    if (found.size === 0) return;
    const lines = [...found].sort();
    found = new Set();
    if (report) return appendFileSync(report, lines.map((line) => `${line}\n`).join(""));
    throw new Error(`Changed without asking a right (spec 088, src/__tests__/right-alarm.ts):\n${lines.join("\n")}`);
  });
}
