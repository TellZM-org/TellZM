import type { PrismaClient } from "@prisma/client";
import {
  resolveForm,
  resolveFormAutomation,
  resolveFormProcessTemplate,
  resolveFormSubmission,
  resolveReport,
  resolveReportWidget,
  hasMinRole,
  type WorkspaceResolver,
} from "../../lib/workspace-guard.js";
import {
  WORK_RIGHTS,
  capabilityName,
  capabilityToBool,
  refusalText,
  type Capability,
  type PlainCapability,
  type ReachCapability,
  type WorkRight,
} from "@axon/shared-types";
import { isAdministrator } from "../administrators.js";
import { resolveOptionSource } from "../option-source.service.js";
import { getCapabilityScope, getEffectiveCapabilities, hasCapability, reachesAnyOf } from "../permission-resolver.service.js";
import { resolveRoutine } from "../routine.service.js";

/**
 * What a person needs for each assistant tool. An assistant acts for the person who connected it and may do nothing that
 * person may not. A tool without an entry is refused for everybody (spec 088), and tool-rights.test.ts fails on it.
 *
 * - `capability`: the right that the route of the program asks for. `of` names the argument holding the id of the thing
 *   that is changed. Its maker is looked up and the scope of the right counts: "own" reaches what the person made, "team"
 *   what a teammate made.
 * - `minRole` (no guests) and `administrator` (owner and admins): for things that have no right of their own.
 * - `askedBy`: the function that asks, because it knows the thing.
 * - `none`: why no right is needed.
 *
 * An entry is the first door. It never replaces the check in the service.
 */
type ToolRight =
  | { capability: ReachCapability; of: { arg: string; resolve: WorkspaceResolver } }
  | { capability: ReachCapability; anyReach: string }
  | { capability: PlainCapability };

export type ToolRule = ToolRight | { minRole: "MEMBER" } | { administrator: true } | { askedBy: string } | { none: string };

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
const REPORT_WIDGET = { arg: "widgetId", resolve: resolveReportWidget };
const ROUTINE = { arg: "routineId", resolve: resolveRoutine };
const ROUTINE_TASK = { arg: "routineTaskId", resolve: resolveRoutineOfTask };
const RUN_ASKED_BY_SERVICE = "cancelInstanceBy asks act_on_process_stages for the run itself";

const GROUPS: Array<ToolRule & { tools: string[] }> = [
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
  { capability: "edit_forms", anyReach: "makes something new", tools: ["option_sources_create"] },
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
      "list_processes", "get_process_dashboard", "list_process_checklists", "get_process_checklist", "get_process_checklist_run",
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
  { capability: "manage_process_status", anyReach: RUN_ASKED_BY_SERVICE, tools: ["cancel_form_process_instance"] },
  {
    capability: "trigger_processes",
    tools: [
      "trigger_form_process", "get_form_process_draft", "create_form_process_draft", "update_form_process_draft_fields",
      "discard_form_process_draft", "submit_form_process_draft", "start_process_checklist_run",
    ],
  },
  // Reports
  { capability: "view_reports", tools: ["list_reports", "get_report", "get_report_data"] },
  { capability: "create_reports", tools: ["create_report"] },
  { capability: "manage_reports", of: REPORT, tools: ["update_report", "delete_report", "add_report_widget"] },
  { capability: "manage_reports", of: REPORT_WIDGET, tools: ["update_report_widget"] },
  // Roles (spec 086: a role decides which projects a person sees)
  { capability: "view_members", tools: ["list_workspace_roles"] },
  {
    capability: "manage_roles",
    tools: ["create_workspace_role", "add_user_to_role", "remove_user_from_role", "delete_workspace_role"],
  },
  // Routines
  { capability: "view_routines", tools: ["list_routines", "get_routine", "list_routine_runs", "get_routine_task_values"] },
  {
    capability: "manage_routines",
    of: ROUTINE,
    tools: ["update_routine", "add_routine_step", "update_step_field_type", "set_step_formula"],
  },
  { capability: "manage_routines", of: ROUTINE_TASK, tools: ["update_routine_task"] },
  {
    capability: "manage_routines",
    anyReach: "filling in a step is work other people are invited to, as on the page of the run",
    tools: ["submit_routine_task_value"],
  },
  // Work on a running process
  {
    askedBy: "requireStageActor: whether the stage is the person's",
    tools: ["transition_form_process_instance", "fire_form_process_action", "accept_form_process_prefills", "resume_form_process_instance"],
  },
  // General
  { none: "shows only the person's own connection", tools: ["whoami", "get_connected_workspace"] },
  { none: "describes the tools, nothing of the workspace", tools: ["describe_tools"] },
  { none: "each call inside is asked on its own (checkAccess)", tools: ["batch", "query"] },
  // Apps
  { askedBy: "canViewApp and openParts", tools: ["list_apps", "get_app", "list_app_instances", "get_app_instance"] },
  { minRole: "MEMBER", tools: ["create_app", "duplicate_app"] },
  {
    askedBy: "canEditApp; the parts by openParts, the wires by wireCapabilityRefusal",
    tools: [
      "update_app", "delete_app", "add_app_component", "update_app_component", "delete_app_component", "reorder_app_components",
      "create_app_wire", "update_app_wire", "delete_app_wire", "delete_app_instance", "attach_app_instance_pointer",
    ],
  },
  { askedBy: "canUseApp; the app itself says whether guests may use it", tools: ["create_app_instance", "update_app_instance"] },
  { none: "the catalogue is the same for everybody", tools: ["list_app_templates"] },
  { administrator: true, tools: ["install_app_template"] },
  // Logs
  { askedBy: "listInvocations: only one's own calls without view_audit_log", tools: ["list_mcp_invocations"] },
  { none: "the history of tasks, which their readers see on the task; closed ones come without content", tools: ["list_workspace_activity"] },
  { askedBy: "tableOpens", tools: ["list_record_activity"] },
  // Data tables: there is no right for them. In a space its role is asked too (assertTableWrite).
  {
    askedBy: "openTableIds",
    tools: [
      "list_base_tables", "get_base_table", "list_base_records", "query_base_records", "get_base_record", "search_base_records",
      "list_base_views", "export_base_table",
    ],
  },
  {
    minRole: "MEMBER",
    tools: [
      "create_base_table", "update_base_table", "create_base_field", "update_base_field", "delete_base_field", "create_base_view", "update_base_view",
      "create_base_record", "update_base_record", "bulk_records", "upsert_base_record", "delete_base_record",
    ],
  },
  { administrator: true, tools: ["delete_base_table"] },
  { askedBy: "openTableIds for the list, which guests may read; recordLinkRefusal for a change", tools: ["manage_record_links"] },
  // Calendar
  { askedBy: "canViewSubCalendar", tools: ["list_sub_calendars", "get_sub_calendar", "list_calendar_events", "query_calendar_range"] },
  { askedBy: "createSubCalendar: by its scope and the type of the membership", tools: ["create_sub_calendar"] },
  {
    askedBy: "canEditSubCalendar",
    tools: [
      "update_sub_calendar", "delete_sub_calendar", "create_calendar_event", "update_calendar_event", "delete_calendar_event",
      "list_sub_calendar_access", "grant_sub_calendar_access", "revoke_sub_calendar_access",
    ],
  },
  { askedBy: "setMembershipsForEntity: the right for the thing and for the calendar", tools: ["list_entity_calendar_memberships", "set_entity_calendar_memberships"] },
  // Diagrams and their folders
  { askedBy: "listFolders: the folders of the library that the person sees", tools: ["list_diagram_folders"] },
  { askedBy: "canEditFolder", tools: ["rename_diagram_folder", "delete_diagram_folder"] },
  { minRole: "MEMBER", tools: ["create_diagram_folder", "create_whiteboard_in_library", "create_diagram_in_library"] },
  {
    askedBy: "canViewWhiteboard",
    tools: [
      "list_whiteboards", "list_diagrams", "list_page_whiteboards", "list_library_whiteboards", "find_whiteboard", "get_whiteboard",
      "get_shape", "get_connection", "list_whiteboard_embeds", "export_whiteboard_image", "get_drawio_xml", "list_drawio_pages",
    ],
  },
  { askedBy: "assertPageAllows(edit)", tools: ["create_whiteboard_in_page", "create_whiteboard_embed_block", "delete_whiteboard_embed_block"] },
  {
    askedBy: "canEditWhiteboard",
    tools: [
      "move_whiteboard_to_folder", "update_whiteboard_title", "promote_whiteboard_to_library", "move_whiteboard_to_page", "delete_whiteboard",
      "set_library_whiteboard_permissions", "revoke_library_whiteboard_permission",
      "add_shape", "add_shapes_batch", "update_shape", "delete_shape", "add_connection", "update_connection", "delete_connection",
      "auto_layout", "align_shapes", "distribute_shapes", "set_z_order", "group_shapes", "ungroup_shapes", "replace_whiteboard_scene",
      "set_drawio_xml", "append_drawio_page", "clear_drawio_xml",
    ],
  },
  // GTD
  {
    none: "only the person's own list in their personal workspace",
    tools: ["list_gtd_items", "get_gtd_item", "create_gtd_item", "update_gtd_item", "delete_gtd_item", "toggle_gtd_checklist"],
  },
  // Pages
  {
    askedBy: "pageWhere, assertPageOpens",
    tools: [
      "list_pages", "search_pages", "get_page", "get_page_fingerprints", "get_page_blocks", "get_block_by_index", "list_page_backlinks",
      "list_page_comments",
    ],
  },
  { askedBy: "assertTemplateReadable", tools: ["list_page_templates", "get_template_variables", "list_template_categories"] },
  // Project and space of a new page are asked by createPage, reading of the copied one by duplicatePage.
  { minRole: "MEMBER", tools: ["create_page", "duplicate_page", "instantiate_template", "create_template"] },
  {
    askedBy: "assertPageAllows(edit); what is embedded is asked when it is shown",
    tools: [
      "update_page", "append_blocks", "insert_blocks", "update_block", "delete_block", "reorder_blocks", "move_block", "swap_blocks",
      "delete_block_by_index", "update_block_by_index", "move_page", "archive_page", "restore_page", "clone_block",
      "create_button_block", "create_progress_block", "create_guidance_block", "create_scorecard_block", "create_gate_block",
      "embed_table_view", "embed_report_widget", "embed_space_posts", "embed_project_tasks", "embed_routine",
    ],
  },
  { askedBy: "assertPageAllows(comment)", tools: ["add_comment", "resolve_comment"] },
  { none: "they do nothing yet and always answer so; whoever builds them replaces this entry", tools: ["publish_page", "export_page"] },
  // Processes on projects and process checklists
  { capability: "manage_processes", anyReach: "makes something new", tools: ["create_process_template"] },
  { askedBy: "canEditProcessTemplate", tools: ["update_process_template", "delete_process_template"] },
  { capability: "create_projects", tools: ["clone_process_template"] },
  { askedBy: "setRunItemStatus: its assignee, or act_on_process_stages", tools: ["complete_checklist_item"] },
  { askedBy: "openTask(read)", tools: ["get_task_guidance"] },
  {
    askedBy: "openTask(edit_tasks)",
    tools: [
      "toggle_checklist_item", "update_task_guidance", "create_checklist_item", "set_checklist_item_mandatory", "delete_checklist_item", "log_task_error",
    ],
  },
  { askedBy: "openTask(take_part): a remark, not a change of the task", tools: ["flag_checklist_item"] },
  // Projects
  { askedBy: "projectWhere, openProject(read)", tools: ["list_projects", "get_project", "list_project_fields", "get_project_document", "list_sections"] },
  { capability: "create_projects", tools: ["create_project"] },
  {
    askedBy: "openProject(edit_projects)",
    tools: [
      "update_project", "create_project_field", "update_project_field", "delete_project_field", "set_project_document_section", "replace_project_document",
    ],
  },
  { askedBy: "openProject(manage_sections)", tools: ["create_section", "update_section", "delete_section"] },
  { capability: "view_members", tools: ["list_project_members"] },
  { askedBy: "canManageProjectMembers", tools: ["add_project_member", "remove_project_member"] },
  // Tasks
  { askedBy: "taskWhere, openTask(read)", tools: ["list_tasks", "search_tasks", "get_task", "list_task_comments", "list_task_attachments"] },
  { capability: "create_tasks", tools: ["create_task"] },
  {
    askedBy: "openTask(edit_tasks)",
    tools: ["update_task", "move_task", "create_task_attachment_from_url", "set_task_field_value", "add_tag_to_task", "remove_tag_from_task"],
  },
  { askedBy: "openTask(delete_tasks)", tools: ["delete_task"] },
  { askedBy: "openTask(take_part)", tools: ["create_task_comment", "create_comment_attachment_from_url"] },
  { askedBy: "the comment service: its author; to delete also delete_tasks", tools: ["update_task_comment", "delete_task_comment"] },
  { askedBy: "deleteAttachment: edit_tasks, in a comment its author", tools: ["delete_attachment"] },
  // Spaces: every member reads them, the role in the space decides about changes.
  { askedBy: "assertSpaceReadable", tools: ["list_spaces", "get_space", "list_space_entries", "get_space_entry", "get_space_entry_media"] },
  { askedBy: "assertEntryReadable; readers of a space may do this", tools: ["react_to_entry", "vote_on_entry"] },
  { askedBy: "spaceWriteRefusal(contribute)", tools: ["create_space_entry", "add_space_comment"] },
  { askedBy: "spaceWriteRefusal(edit, delete) with the entry", tools: ["update_space_entry", "delete_space_entry", "add_space_entry_media"] },
  {
    askedBy: "spaceRoleRefusal(structure): managers of the space",
    tools: [
      "pin_space_entry", "unpin_space_entry", "update_space", "delete_space",
      "create_space_content_type", "update_space_content_type", "delete_space_content_type",
    ],
  },
  { minRole: "MEMBER", tools: ["create_space"] },
  { askedBy: "spaceRoleRefusal(structure) and openProject(edit_projects)", tools: ["link_project_to_space", "unlink_project_from_space"] },
  // Teams
  { askedBy: "the team service: active members; people cut by getVisiblePeople", tools: ["list_teams", "get_team"] },
  { capability: "manage_teams", tools: ["create_team", "delete_team"] },
  { askedBy: "the team service: manage_teams or the lead of the team, and role-limits.ts", tools: ["update_team", "add_team_member", "remove_team_member"] },
  // Versions
  { askedBy: "checkEntityEditAccess", tools: ["list_entity_versions", "get_entity_version", "create_entity_checkpoint", "restore_entity_version"] },
  // Wikis
  { none: "every member reads the wikis; closed pages are left out", tools: ["list_wikis", "get_wiki", "get_wiki_staleness"] },
  {
    minRole: "MEMBER",
    tools: ["create_wiki", "update_wiki", "delete_wiki", "add_wiki_page", "remove_wiki_page", "verify_wiki_page", "unverify_wiki_page"],
  },
  // Workspace
  { askedBy: "getVisiblePeople; type, address and day of joining only with view_members", tools: ["list_workspace_members"] },
  { none: "the names of the tags are for every member", tools: ["list_tags"] },
  { none: "only the person's own buckets; the thing put in must be open (assertBucketEntityInWorkspace)", tools: ["list_buckets", "assign_to_bucket"] },
  { none: "only the person's own, of this workspace", tools: ["list_notifications", "mark_notification_read"] },
  { askedBy: "createCrossEntityLink: the role in the space, and the thing must be open", tools: ["create_cross_entity_link"] },
  { askedBy: "listLinksByRecord, listLinksByEntity: table and thing must be open", tools: ["list_cross_entity_links"] },
];

export const TOOL_RIGHTS: ReadonlyMap<string, ToolRule> = GROUPS.reduce((entries, { tools, ...rule }) => {
  for (const tool of tools) {
    if (entries.has(tool)) throw new Error(`Two entries for the assistant tool ${tool}`);
    entries.set(tool, rule);
  }
  return entries;
}, new Map<string, ToolRule>());

type Person = { userId: string; workspaceId: string };

function ruleOf(tool: string, args: Record<string, unknown>): ToolRule | undefined {
  if (tool === "transition_form_process_instance" && args["action"] === "cancel") return { capability: "manage_process_status", anyReach: RUN_ASKED_BY_SERVICE };
  return TOOL_RIGHTS.get(tool);
}

/** The right the person lacks for this call, or null. An unknown id is no refusal here: the tool answers "not found". */
export async function missingToolRight(
  prisma: PrismaClient,
  person: Person,
  tool: string,
  args: Record<string, unknown>,
): Promise<Capability | null> {
  const right = ruleOf(tool, args);
  if (!right || !("capability" in right)) return null;
  const { userId, workspaceId } = person;
  if (!(await hasCapability(prisma, userId, workspaceId, right.capability))) return right.capability;
  if (!("of" in right)) return null;
  const id = args[right.of.arg];
  if (typeof id !== "string") return null;
  const thing = await right.of.resolve(prisma, id);
  if (!thing || thing.workspaceId !== workspaceId) return null;
  const reached = await reachesAnyOf(prisma, userId, workspaceId, right.capability, thing.anyOwnerIds ?? [thing.ownerId]);
  return reached ? null : right.capability;
}

const NO_ENTRY = "This tool is not available: it does not say which right it needs.";
const NO_GUESTS = "Guests cannot do this";
const ONLY_ADMINISTRATORS = "Only owners and admins of the workspace can do this";

function isWorkRight(right: Capability): right is WorkRight {
  return (WORK_RIGHTS as readonly string[]).includes(right);
}

function missingText(right: Capability, scope: "none" | "own" | "team" | "workspace"): string {
  if (isWorkRight(right)) return refusalText(right, scope);
  if (scope === "own") return `Your role includes "${capabilityName(right)}" only for what you made yourself.`;
  if (scope === "team") return `Your role includes "${capabilityName(right)}" only for what people of your teams made.`;
  return `Your role does not include "${capabilityName(right)}".`;
}

/** Why the person may not make this call, or null. */
export async function toolRefusal(
  prisma: PrismaClient,
  person: Person,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ message: string; reason: "TOOL_RIGHT_MISSING" | "ROLE_TOO_LOW" | "CAPABILITY_MISSING"; capability?: Capability } | null> {
  const rule = ruleOf(tool, args);
  if (!rule) return { message: NO_ENTRY, reason: "TOOL_RIGHT_MISSING" };
  const { userId, workspaceId } = person;
  if ("minRole" in rule) {
    return (await hasMinRole(prisma, workspaceId, userId, rule.minRole)) ? null : { message: NO_GUESTS, reason: "ROLE_TOO_LOW" };
  }
  if ("administrator" in rule) return (await isAdministrator(prisma, person)) ? null : { message: ONLY_ADMINISTRATORS, reason: "ROLE_TOO_LOW" };
  const capability = await missingToolRight(prisma, person, tool, args);
  if (!capability) return null;
  return { message: missingText(capability, await getCapabilityScope(prisma, userId, workspaceId, capability)), reason: "CAPABILITY_MISSING", capability };
}

/** For a list of many tools: why the person can never use one, whatever it is called with. Loads the person once. */
export async function toolsClosedTo(prisma: PrismaClient, { userId, workspaceId }: Person): Promise<(tool: string) => string | null> {
  const [{ capabilities }, isMember, isAdmin] = await Promise.all([
    getEffectiveCapabilities(prisma, userId, workspaceId),
    hasMinRole(prisma, workspaceId, userId, "MEMBER"),
    isAdministrator(prisma, { userId, workspaceId }),
  ]);
  return (tool) => {
    const rule = TOOL_RIGHTS.get(tool);
    if (!rule) return NO_ENTRY;
    if ("minRole" in rule) return isMember ? null : NO_GUESTS;
    if ("administrator" in rule) return isAdmin ? null : ONLY_ADMINISTRATORS;
    if (!("capability" in rule) || capabilityToBool(capabilities[rule.capability] ?? false)) return null;
    return missingText(rule.capability, "none");
  };
}
