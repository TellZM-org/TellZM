/**
 * Who writes tasks, projects, sections and what hangs on them (spec 080 T037 for tasks; spec 088, net 2, for the rest).
 *
 * Every file that writes one of these rows stands below, with the number of places and the right that is asked, or the
 * reason why none is. A write is `.task.create|update|delete|…(` on any client (`prisma`, `tx`, …), matched across line
 * breaks. Raw SQL that writes one of these tables is refused everywhere. The test fails on a new file, on a number that
 * changed, and on a line that writes nothing any more.
 *
 * New tasks and changes of tasks belong into `services/task.service.ts` (CLAUDE.md, workflows).
 */
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type Sites = Record<string, [places: number, rightOrReason: string]>;

const DEV = "script for developers";
const DEMO = "makes the demo";
const COPY = "copy of a workspace: the right is asked for the whole copy";
const PURGE = "removes for good what lies in the bin";
const LEAVING = "hands over what somebody who leaves had";
const BIN = "whoever puts it into the bin has asked; openBinEntry asks for the way back";

const WRITERS: Record<string, Sites> = {
  task: {
    "services/task.service.ts": [11, "create_tasks, edit_tasks, delete_tasks"],
    "services/soft-delete.service.ts": [5, BIN],
    "services/section.service.ts": [2, "manage_sections: the tasks of a section follow it"],
    "services/recurring.service.ts": [2, "edit_tasks"],
    "services/process/guidance.service.ts": [1, "edit_tasks"],
    "lib/workflow/action-executor.ts": [8, "create_tasks or edit_tasks, of the person the action runs for"],
    "services/admin/user-archival.categories.ts": [1, LEAVING],
    "services/workspace-duplication/cloners/projects.cloner.ts": [2, COPY],
    "workers/soft-delete-purge.worker.ts": [1, PURGE],
    "cloud/demo/services/seed-workspace.ts": [1, DEMO],
    "scripts/seed-authz-pair.ts": [1, DEV],
    "scripts/verify-mcp-isolation.ts": [2, DEV],
  },
  section: {
    "services/section.service.ts": [4, "manage_sections"],
    "services/soft-delete.service.ts": [3, BIN],
    "services/template-instantiation.service.ts": [1, "create_projects, or manage_sections in a project that exists"],
    "services/process/template.service.ts": [1, "create_projects: sections of the project it makes"],
    "services/page/page-template-action.service.ts": [1, "create_projects: sections of the project it makes"],
    "services/form-process/on-complete-actions.ts": [1, "create_projects: sections of the project it makes"],
    "services/admin/user-archival.categories.ts": [1, LEAVING],
    "services/workspace-duplication/cloners/projects.cloner.ts": [1, COPY],
    "workers/soft-delete-purge.worker.ts": [1, PURGE],
    "cloud/demo/services/seed-workspace.ts": [1, DEMO],
    "scripts/seed-authz-pair.ts": [1, DEV],
  },
  project: {
    "services/project-create.ts": [1, "create_projects, asked by its callers"],
    "services/project.service.ts": [2, "edit_projects"],
    "services/project-document.service.ts": [2, "edit_projects; the first opening stores the empty document"],
    "services/soft-delete.service.ts": [2, BIN],
    "services/task.service.ts": [2, "whether a project is complete follows from its tasks"],
    "services/process/template.service.ts": [3, "the process of a project: manage_processes"],
    "services/process/error-log.service.ts": [1, "edit_tasks: a reopened task opens its project again"],
    "services/apps/part-rights.ts": [1, "delete_projects: parts of a deleted app or record"],
    "ee/companies/workspace-move.service.ts": [1, "a workspace moves to another company"],
    "workers/soft-delete-purge.worker.ts": [1, PURGE],
    "scripts/seed-authz-pair.ts": [1, DEV],
    "scripts/verify-mcp-isolation.ts": [3, DEV],
  },
  checklistItem: {
    "services/checklist.service.ts": [6, "edit_tasks"],
    "services/soft-delete.service.ts": [6, BIN],
    "services/admin/user-archival.categories.ts": [1, LEAVING],
    "workers/soft-delete-purge.worker.ts": [1, PURGE],
    "cloud/demo/services/seed-workspace.ts": [1, DEMO],
  },
  customFieldValue: {
    "services/custom-field.service.ts": [3, "edit_tasks"],
    "services/workspace-duplication/cloners/custom-fields.cloner.ts": [1, COPY],
  },
  customField: {
    "services/custom-field.service.ts": [4, "edit_projects"],
    "services/workspace-duplication/cloners/custom-fields.cloner.ts": [1, COPY],
  },
  taskTag: {
    "services/tag.service.ts": [3, "edit_tasks"],
    "services/workspace-duplication/cloners/tags.cloner.ts": [1, COPY],
    "cloud/demo/services/seed-workspace.ts": [1, DEMO],
  },
  taskLink: { "services/task-link.service.ts": [3, "edit_tasks"] },
  taskWatcher: { "services/task-watcher.service.ts": [2, "take_part: everybody follows for themselves"] },
  recurringRule: {
    "services/recurring.service.ts": [4, "edit_tasks"],
    "workers/recurring-task.worker.ts": [3, "notes when a task was repeated"],
  },
  projectView: {
    "services/project-view.service.ts": [4, "edit_projects"],
    "services/view-config.service.ts": [1, "edit_projects"],
  },
  attachment: {
    "services/file-upload.service.ts": [2, "edit_tasks; in a comment take_part"],
    "services/soft-delete.service.ts": [6, BIN],
    "workers/soft-delete-purge.worker.ts": [1, PURGE],
  },
};

const METHODS = "(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)";
const tableOf = (rows: string): string => rows.charAt(0).toUpperCase() + rows.slice(1);

const sources = new Map<string, string>();
(function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith(".ts")) sources.set(path.relative(SRC, full).split(path.sep).join("/"), readFileSync(full, "utf8"));
  }
})(SRC);

describe.each(Object.entries(WRITERS))("who writes %s rows", (rows, known) => {
  it("is known, with the right that is asked", () => {
    const write = new RegExp(`\\.${rows}\\s*\\.\\s*${METHODS}\\s*\\(`, "g");
    const problems: string[] = [];
    for (const [file, text] of sources) {
      const places = (text.match(write) ?? []).length;
      const [expected] = known[file] ?? [0];
      if (places !== expected) problems.push(`${file}: ${places} place(s), the list says ${expected}`);
    }
    for (const file of Object.keys(known)) {
      // The published copy has neither the folders of an edition nor every script.
      if (HAS_CLOUD_TREE && !sources.has(file)) problems.push(`${file}: does not exist`);
    }
    expect(problems).toEqual([]);
  });

  it("is not raw SQL", () => {
    const raw = new RegExp(`(?:UPDATE|INSERT\\s+INTO|DELETE\\s+FROM)\\s+"${tableOf(rows)}"`);
    expect([...sources].filter(([, text]) => raw.test(text)).map(([file]) => file)).toEqual([]);
  });
});
