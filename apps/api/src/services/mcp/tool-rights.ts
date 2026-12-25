import type { PrismaClient } from "@prisma/client";
import {
  resolveForm,
  resolveFormAutomation,
  resolveFormProcessTemplate,
  resolveFormSubmission,
  resolveReport,
  type WorkspaceResolver,
} from "../../lib/workspace-guard.js";
import { resolveOptionSource } from "../option-source.service.js";
import { decideScopedAccess, hasCapability } from "../permission-resolver.service.js";
import { resolveRoutine } from "../routine.service.js";

/**
 * The right a person needs for each assistant tool on forms, processes,
 * reports, routines and roles: the same one the route of the program asks for
 * (FORMS_RIGHTS and its sisters in routes/). An assistant acts for the person
 * who connected it and may do nothing that person may not.
 *
 * `of` names the argument holding the id of the thing that is changed. Its
 * maker is looked up and the scope of the right counts: "own" reaches what
 * the person made, "team" what a teammate made.
 *
 * Every tool of the first four modules stands here, or in CHECKED_BY_SERVICE with
 * its reason; tool-rights.test.ts fails on one that does not.
 */
type ToolRight = { capability: string; of?: { arg: string; resolve: WorkspaceResolver } };

const resolveRoutineOfTask: WorkspaceResolver = async (prisma, id) => {
  const task = await prisma.routineTask.findUnique({ where: { id }, select: { routineId: true } });
  return task ? resolveRoutine(prisma, task.routineId) : null;
};

const FORM = { arg: "form_id", resolve: resolveForm };
const FORM_ACTION = { arg: "automation_id", resolve: resolveFormAutomation };
const ENTRY = { arg: "submission_id", resolve: resolveFormSubmission };
const SOURCE = { arg: "source_id", resolve: resolveOptionSource };
const PROCESS = { arg: "template_id", resolve: resolveFormProcessTemplate };
const REPORT = { arg: "reportId", resolve: resolveReport };
const ROUTINE = { arg: "routineId", resolve: resolveRoutine };
const ROUTINE_TASK = { arg: "routineTaskId", resolve: resolveRoutineOfTask };

const GROUPS: Array<ToolRight & { tools: string[] }> = [
  // Forms
  {
    capability: "view_forms",
    tools: [
      "forms_list", "forms_get", "forms_preview", "forms_validate_schema", "forms_list_cascade_rules", "forms_test_cascade",
      "forms_list_conditional_rules", "forms_test_expression", "forms_list_actions", "forms_test_action",
      "forms_get_translation_coverage", "forms_export_translations", "forms_suggest_translations", "forms_get_linked_entities",
      "option_sources_list", "option_sources_get", "option_sources_resolve",
    ],
  },
  {
    capability: "create_forms",
    tools: ["forms_create", "forms_create_from_schema", "forms_duplicate", "forms_save_as_template", "forms_clone_from_template"],
  },
  {
    capability: "edit_forms",
    of: FORM,
    tools: [
      "forms_update_metadata", "forms_publish", "forms_archive", "forms_set_public", "forms_set_submission_statuses",
      "forms_add_field", "forms_update_field", "forms_add_section", "forms_update_section", "forms_reorder_sections",
      "forms_add_page_break", "forms_add_rich_text_block", "forms_set_column_layout", "forms_set_section_visibility",
      "forms_set_cascade_rule", "forms_add_conditional_rule", "forms_update_conditional_rule",
      "forms_add_table_group", "forms_update_table_group", "forms_delete_table_group",
      "forms_add_table_group_subfield", "forms_update_table_group_subfield", "forms_delete_table_group_subfield",
      "forms_add_checklist", "forms_add_checklist_item", "forms_reorder_checklist_items",
      "forms_add_approval_step", "forms_update_approval_step", "forms_add_action",
      "forms_bulk_import_translations", "forms_link_to_entity", "forms_unlink_from_entity",
    ],
  },
  { capability: "edit_forms", of: FORM_ACTION, tools: ["forms_update_action"] },
  { capability: "edit_forms", tools: ["option_sources_create"] },
  { capability: "edit_forms", of: SOURCE, tools: ["option_sources_update", "option_sources_add_options", "option_sources_update_option"] },
  {
    capability: "delete_forms",
    of: FORM,
    tools: [
      "forms_delete", "forms_delete_field", "forms_delete_section", "forms_delete_checklist_item", "forms_delete_approval_step",
      "forms_remove_cascade_rule", "forms_remove_conditional_rule",
    ],
  },
  { capability: "delete_forms", of: FORM_ACTION, tools: ["forms_delete_action"] },
  { capability: "delete_forms", of: SOURCE, tools: ["option_sources_delete"] },
  { capability: "submit_forms", tools: ["submissions_submit"] },
  { capability: "manage_form_submissions", of: FORM, tools: ["submissions_list", "submissions_export_csv"] },
  {
    capability: "manage_form_submissions",
    of: ENTRY,
    tools: ["submissions_get", "submissions_update_values", "submissions_transition_status", "submissions_delete"],
  },
  // Processes
  {
    capability: "view_processes",
    tools: [
      "list_form_process_templates", "get_form_process_template", "list_form_process_instances", "get_form_process_instance",
      "suggest_form_process_name_template", "validate_form_process_template_spec", "simulate_form_process_run",
    ],
  },
  { capability: "create_processes", tools: ["create_form_process_template_from_spec"] },
  {
    capability: "edit_processes",
    of: PROCESS,
    tools: [
      "update_form_process_template_from_spec", "add_form_process_node", "update_form_process_node", "delete_form_process_node",
      "add_form_process_edge", "update_form_process_edge", "delete_form_process_edge",
    ],
  },
  { capability: "manage_process_status", of: PROCESS, tools: ["publish_form_process_template", "archive_form_process_template"] },
  { capability: "manage_process_status", tools: ["cancel_form_process_instance"] },
  {
    capability: "trigger_processes",
    tools: [
      "trigger_form_process", "get_form_process_draft", "create_form_process_draft", "update_form_process_draft_fields",
      "discard_form_process_draft", "submit_form_process_draft",
    ],
  },
  // Reports
  { capability: "view_reports", tools: ["list_reports", "get_report", "get_report_data"] },
  { capability: "create_reports", tools: ["create_report"] },
  { capability: "manage_reports", of: REPORT, tools: ["update_report", "delete_report", "add_report_widget", "update_report_widget"] },
  // Roles (spec 086: a role decides which projects a person sees)
  { capability: "view_members", tools: ["list_workspace_roles"] },
  {
    capability: "manage_roles",
    tools: ["create_workspace_role", "add_user_to_role", "remove_user_from_role", "delete_workspace_role"],
  },
  // Routines
  { capability: "view_routines", tools: ["list_routines", "get_routine", "list_routine_runs"] },
  {
    capability: "manage_routines",
    of: ROUTINE,
    tools: ["update_routine", "add_routine_step", "update_step_field_type", "set_step_formula"],
  },
  { capability: "manage_routines", of: ROUTINE_TASK, tools: ["update_routine_task"] },
];

/** Work on a running process: the engine asks whether the stage is the person's (requireStageActor). */
export const CHECKED_BY_SERVICE = new Set([
  "transition_form_process_instance",
  "fire_form_process_action",
  "accept_form_process_prefills",
  "resume_form_process_instance",
]);

export const TOOL_RIGHTS: ReadonlyMap<string, ToolRight> = new Map(
  GROUPS.flatMap(({ tools, ...right }) => tools.map((tool) => [tool, right] as const)),
);

function rightOf(tool: string, args: Record<string, unknown>): ToolRight | undefined {
  if (tool === "transition_form_process_instance" && args["action"] === "cancel") return { capability: "manage_process_status" };
  return TOOL_RIGHTS.get(tool);
}

/** The right the person lacks for this call, or null. An unknown id is no refusal here: the tool answers "not found". */
export async function missingToolRight(
  prisma: PrismaClient,
  person: { userId: string; workspaceId: string },
  tool: string,
  args: Record<string, unknown>,
): Promise<string | null> {
  const right = rightOf(tool, args);
  if (!right) return null;
  const { userId, workspaceId } = person;
  if (!(await hasCapability(prisma, userId, workspaceId, right.capability))) return right.capability;
  const id = right.of && args[right.of.arg];
  if (!right.of || typeof id !== "string") return null;
  const thing = await right.of.resolve(prisma, id);
  if (!thing || thing.workspaceId !== workspaceId) return null;
  const decision = await decideScopedAccess(prisma, userId, workspaceId, right.capability, [thing.ownerId]);
  return decision === "allowed" ? null : right.capability;
}
