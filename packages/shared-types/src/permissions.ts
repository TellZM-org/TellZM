import { z } from "zod";

export const PermissionSubjectTypeEnum = z.enum(["TEAM", "USER"]);
export type PermissionSubjectType = z.output<typeof PermissionSubjectTypeEnum>;

export const PermissionResourceTypeEnum = z.enum(["WORKSPACE", "PROJECT", "TEAM", "ROUTINE", "TEMPLATE", "WORKFLOW", "INTEGRATION"]);
export type PermissionResourceType = z.output<typeof PermissionResourceTypeEnum>;

export const PermissionLevelEnum = z.enum(["NONE", "VIEW", "CREATE", "EDIT", "DELETE", "MANAGE"]);
export type PermissionLevel = z.output<typeof PermissionLevelEnum>;

export const PermissionActionEnum = z.enum(["GRANT", "REVOKE", "UPDATE"]);
export type PermissionAction = z.output<typeof PermissionActionEnum>;

export const GrantPermissionSchema = z.object({
  subjectType: PermissionSubjectTypeEnum,
  subjectId: z.string(),
  resourceType: PermissionResourceTypeEnum,
  resourceId: z.string().nullable().optional(),
  level: PermissionLevelEnum,
});
export type GrantPermissionInput = z.output<typeof GrantPermissionSchema>;

export type PermissionDTO = {
  id: string;
  subjectType: PermissionSubjectType;
  subjectId: string;
  resourceType: PermissionResourceType;
  resourceId: string | null;
  level: PermissionLevel;
  subject: { id: string; name: string; type: "team" | "user" };
  resource: { id: string | null; name: string | null };
  /** About a project that is closed to the reader (spec 086): the entry stays and does not say which one. */
  closed?: true;
};

export type EffectivePermissionsDTO = {
  userId: string;
  role: string;
  permissions: Record<string, Record<string, string>>;
};

export type PermissionAuditLogDTO = {
  id: string;
  actorId: string;
  action: PermissionAction;
  subjectType: PermissionSubjectType;
  subjectId: string;
  resourceType: PermissionResourceType;
  resourceId: string | null;
  oldLevel: PermissionLevel | null;
  newLevel: PermissionLevel | null;
  createdAt: string;
  actor: { name: string | null; email: string };
  subject: { name: string; type: "team" | "user" };
  closed?: true;
};

// Permission level ordinal values for comparison
export const PERMISSION_LEVEL_ORDER: Record<string, number> = {
  NONE: 0,
  VIEW: 1,
  CREATE: 2,
  EDIT: 3,
  DELETE: 4,
  MANAGE: 5,
};

// ---------------------------------------------------------------------------
// Role-Based Permissions (035-granular-permissions)
// ---------------------------------------------------------------------------

// Scope levels for content capabilities: determines WHOSE content the user can act on
// "none" = no access, "own" = only own content, "team" = own teams' content, "workspace" = all
export const CAPABILITY_SCOPES = ["none", "own", "team", "workspace"] as const;
export type CapabilityScope = (typeof CAPABILITY_SCOPES)[number];

export const CapabilityScopeEnum = z.enum(CAPABILITY_SCOPES);

// Scope ordinal for comparison: workspace > team > own > none
export const SCOPE_ORDER: Record<CapabilityScope, number> = {
  none: 0,
  own: 1,
  team: 2,
  workspace: 3,
};

export const CAPABILITY_NAMES = [
  "view_projects", "create_projects", "edit_projects", "delete_projects",
  "create_tasks", "edit_tasks", "delete_tasks", "manage_sections",
  "view_members", "invite_members", "manage_members", "manage_teams",
  "view_routines", "create_routines", "manage_routines",
  "view_processes", "manage_processes",
  // Form-based process capabilities (feature 054 / permissions extension):
  // view_processes  — see templates/instances at this scope
  // create_processes — create new FormProcessTemplate
  // edit_processes  — edit template spec (nodes/edges/actions/version-bump)
  // delete_processes — archive/delete templates
  // manage_process_status — change template status (DRAFT/PUBLISHED/ARCHIVED)
  // trigger_processes — fire a new FormProcessInstance from a published template
  // act_on_process_stages — click Request/Review/Cancel/Reject/Complete on assigned stages
  "create_processes", "edit_processes", "delete_processes",
  "manage_process_status", "trigger_processes", "act_on_process_stages",
  // Forms (separate from form-process):
  "view_forms", "create_forms", "edit_forms", "delete_forms",
  "submit_forms", "manage_form_submissions",
  // Formulas / Jinja playground (feature 074):
  "view_formulas", "create_formulas", "edit_formulas", "delete_formulas",
  "view_reports", "create_reports", "manage_reports",
  "manage_integrations", "manage_workflows", "use_mcp_tools",
  "access_settings", "manage_roles",
  "view_audit_log", "manage_deleted_items",
] as const;

export type Capability = (typeof CAPABILITY_NAMES)[number];

/** The name of a right as the role editor shows it: "Manage Teams". */
export function capabilityName(capability: Capability): string {
  return capability.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// Capabilities that support scoped access (content-related)
const SCOPED = [
  "view_projects", "edit_projects", "delete_projects",
  "edit_tasks", "delete_tasks", "manage_sections",
  "view_routines", "manage_routines",
  "view_reports", "manage_reports",
  "view_processes", "manage_processes",
  // Process-extension scoped caps
  "edit_processes", "delete_processes", "manage_process_status",
  "trigger_processes", "act_on_process_stages",
  // Forms scoped caps
  "view_forms", "edit_forms", "delete_forms",
  "submit_forms", "manage_form_submissions",
  // Formulas scoped caps (feature 074)
  "view_formulas", "edit_formulas", "delete_formulas",
] as const satisfies readonly Capability[];

export const SCOPED_CAPABILITIES: ReadonlySet<string> = new Set<string>(SCOPED);

/**
 * Rights that reach the whole workspace or nothing. The view rights by decision of the owner, 2026-12-20: reading a form, report,
 * process, routine or formula is not limited to its maker or their team, so "own" and "team" are not
 * offered; a stored one means the whole workspace, which is what it always did.
 */
const WORKSPACE_OR_NONE = [
  "view_forms", "view_reports", "view_processes", "view_routines", "view_formulas",
  // Filling in a form or starting a process makes something new, so there is nothing of a team in it (spec 088, FR-021).
  "submit_forms", "trigger_processes",
] as const satisfies readonly Capability[];

export const WORKSPACE_OR_NONE_CAPABILITIES: ReadonlySet<string> = new Set<string>(WORKSPACE_OR_NONE);

/**
 * Rights that can be limited to one's own things or those of one's team. Whoever asks one of them says whose thing it
 * is, or writes down why the reach has no meaning there (spec 088, FR-021).
 */
export type ReachCapability = Exclude<(typeof SCOPED)[number], (typeof WORKSPACE_OR_NONE)[number]>;
export type PlainCapability = Exclude<Capability, ReachCapability>;

/** The scopes a scoped right can be given. */
export function scopeChoices(capability: string): readonly CapabilityScope[] {
  return WORKSPACE_OR_NONE_CAPABILITIES.has(capability)
    ? (["none", "workspace"] as const)
    : (["none", "own", "team", "workspace"] as const);
}

/** A role's rights with each value one its right can take: "own" or "team" of a whole-workspace right becomes "workspace". */
export function normalizeCapabilities<T extends Partial<Record<string, CapabilityValue>>>(caps: T): T {
  let out: T | null = null;
  for (const cap of WORKSPACE_OR_NONE_CAPABILITIES) {
    const v = caps[cap];
    if (v === "own" || v === "team") {
      out ??= { ...caps };
      (out as Record<string, CapabilityValue>)[cap] = "workspace";
    }
  }
  return out ?? caps;
}

// Non-scoped capabilities remain boolean (true/false)
// create_* are boolean (you can either create or not — scope doesn't apply to new items)
// Admin capabilities are boolean (workspace-wide or nothing)
export const BOOLEAN_CAPABILITIES: ReadonlySet<string> = new Set<string>(
  CAPABILITY_NAMES.filter((c) => !SCOPED_CAPABILITIES.has(c)),
);

// Capability value: either a scope level (for scoped caps) or boolean (for non-scoped)
export type CapabilityValue = CapabilityScope | boolean;

// The capabilities object stored in the role's JSON column
export type Capabilities = Record<Capability, CapabilityValue>;

// Helper: normalize a capability value to boolean for simple checks
export function capabilityToBool(val: CapabilityValue): boolean {
  if (typeof val === "boolean") return val;
  return val !== "none";
}

// Helper: normalize a capability value to scope for scope-aware checks
export function capabilityToScope(val: CapabilityValue): CapabilityScope {
  if (typeof val === "boolean") return val ? "workspace" : "none";
  return val;
}

const ALL_WORKSPACE: Capabilities = {
  view_projects: "workspace", create_projects: true, edit_projects: "workspace", delete_projects: "workspace",
  create_tasks: true, edit_tasks: "workspace", delete_tasks: "workspace", manage_sections: "workspace",
  view_members: true, invite_members: true, manage_members: true, manage_teams: true,
  view_routines: "workspace", create_routines: true, manage_routines: "workspace",
  view_processes: "workspace", manage_processes: "workspace",
  create_processes: true, edit_processes: "workspace", delete_processes: "workspace",
  manage_process_status: "workspace", trigger_processes: "workspace", act_on_process_stages: "workspace",
  view_forms: "workspace", create_forms: true, edit_forms: "workspace", delete_forms: "workspace",
  submit_forms: "workspace", manage_form_submissions: "workspace",
  view_formulas: "workspace", create_formulas: true, edit_formulas: "workspace", delete_formulas: "workspace",
  view_reports: "workspace", create_reports: true, manage_reports: "workspace",
  manage_integrations: true, manage_workflows: true, use_mcp_tools: true,
  access_settings: true, manage_roles: true,
  view_audit_log: true, manage_deleted_items: true,
};

export const BUILT_IN_ROLE_DEFAULTS = {
  OWNER: {
    name: "Owner",
    description: "Full access to everything. Cannot be modified.",
    capabilities: { ...ALL_WORKSPACE },
  },
  ADMIN: {
    name: "Admin",
    description: "Full access to everything. Editable by owner.",
    capabilities: { ...ALL_WORKSPACE },
  },
  SUPERVISOR: {
    name: "Supervisor",
    description: "Workspace-wide visibility with team management. Can moderate all content but cannot manage roles or integrations.",
    capabilities: {
      view_projects: "workspace", create_projects: true, edit_projects: "workspace", delete_projects: "team",
      create_tasks: true, edit_tasks: "workspace", delete_tasks: "team", manage_sections: "workspace",
      view_members: true, invite_members: true, manage_members: false, manage_teams: true,
      view_routines: "workspace", create_routines: true, manage_routines: "workspace",
      view_processes: "workspace", manage_processes: "workspace",
      create_processes: true, edit_processes: "team", delete_processes: "team",
      manage_process_status: "team", trigger_processes: "workspace", act_on_process_stages: "workspace",
      view_forms: "workspace", create_forms: true, edit_forms: "team", delete_forms: "team",
      submit_forms: "workspace", manage_form_submissions: "workspace",
      view_formulas: "workspace", create_formulas: true, edit_formulas: "team", delete_formulas: "team",
      view_reports: "workspace", create_reports: true, manage_reports: "workspace",
      manage_integrations: false, manage_workflows: true, use_mcp_tools: true,
      access_settings: true, manage_roles: false,
      view_audit_log: true, manage_deleted_items: true,
    },
  },
  TEAM_LEADER: {
    name: "Team Leader",
    description: "Team-scoped leadership. Can view workspace, manage team content, and moderate team members' work.",
    capabilities: {
      view_projects: "workspace", create_projects: true, edit_projects: "workspace", delete_projects: "team",
      create_tasks: true, edit_tasks: "workspace", delete_tasks: "team", manage_sections: "workspace",
      view_members: true, invite_members: false, manage_members: false, manage_teams: false,
      view_routines: "workspace", create_routines: true, manage_routines: "team",
      view_processes: "workspace", manage_processes: false,
      create_processes: true, edit_processes: "team", delete_processes: "team",
      manage_process_status: "team", trigger_processes: "workspace", act_on_process_stages: "team",
      view_forms: "workspace", create_forms: true, edit_forms: "team", delete_forms: "team",
      submit_forms: "workspace", manage_form_submissions: "team",
      view_formulas: "workspace", create_formulas: true, edit_formulas: "team", delete_formulas: "team",
      view_reports: "workspace", create_reports: true, manage_reports: "team",
      manage_integrations: false, manage_workflows: false, use_mcp_tools: true,
      access_settings: false, manage_roles: false,
      view_audit_log: false, manage_deleted_items: false,
    },
  },
  MEMBER: {
    name: "Member",
    description: "Standard member. Sees every project, unless an admin limits \"View Projects\".",
    capabilities: {
      // "workspace" by the owner's decision of 2026-12-24 (spec 086): new members see all projects, an admin
      // limits the role later on purpose. The same for changing tasks, projects and sections (spec 088, 2026-12-27).
      view_projects: "workspace", create_projects: false, edit_projects: "workspace", delete_projects: "own",
      create_tasks: true, edit_tasks: "workspace", delete_tasks: "own", manage_sections: "workspace",
      view_members: true, invite_members: false, manage_members: false, manage_teams: false,
      view_routines: "workspace", create_routines: false, manage_routines: "own",
      view_processes: "workspace", manage_processes: "none",
      create_processes: false, edit_processes: "own", delete_processes: "own",
      // act_on_process_stages is "team" for members by the owner's decision
      // of 2026-12-11 (spec 078 T209): a member acts on their own steps and
      // their teammates'. Roles stored before that date are raised by
      // apps/api/src/scripts/raise-member-step-scope.ts (T227).
      manage_process_status: "none", trigger_processes: "workspace", act_on_process_stages: "team",
      view_forms: "workspace", create_forms: false, edit_forms: "own", delete_forms: "own",
      submit_forms: "workspace", manage_form_submissions: "own",
      view_formulas: "workspace", create_formulas: false, edit_formulas: "own", delete_formulas: "own",
      view_reports: "workspace", create_reports: false, manage_reports: "own",
      manage_integrations: false, manage_workflows: false, use_mcp_tools: false,
      access_settings: false, manage_roles: false,
      view_audit_log: false, manage_deleted_items: false,
    },
  },
  GUEST: {
    name: "Guest",
    // Owner decision, 2026-12-20: a guest sees only what is shared with them, never the workspace's forms,
    // reports, routines, formulas or processes.
    description: "For people from outside. Sees only the projects they were added to and the tasks assigned to them, and changes nothing.",
    capabilities: {
      view_projects: "own", create_projects: false, edit_projects: "none", delete_projects: "none",
      create_tasks: false, edit_tasks: "none", delete_tasks: "none", manage_sections: "none",
      view_members: false, invite_members: false, manage_members: false, manage_teams: false,
      view_routines: "none", create_routines: false, manage_routines: "none",
      view_processes: "none", manage_processes: "none",
      create_processes: false, edit_processes: "none", delete_processes: "none",
      manage_process_status: "none", trigger_processes: "none", act_on_process_stages: "own",
      view_forms: "none", create_forms: false, edit_forms: "none", delete_forms: "none",
      submit_forms: "own", manage_form_submissions: "none",
      view_formulas: "none", create_formulas: false, edit_formulas: "none", delete_formulas: "none",
      view_reports: "none", create_reports: false, manage_reports: "none",
      manage_integrations: false, manage_workflows: false, use_mcp_tools: false,
      access_settings: false, manage_roles: false,
      view_audit_log: false, manage_deleted_items: false,
    },
  },
} as const satisfies Record<string, { name: string; description: string; capabilities: Capabilities }>;

// Zod schemas for role CRUD

export const CapabilityEnum = z.enum(CAPABILITY_NAMES);
const CapabilityValueSchema = z.union([z.boolean(), CapabilityScopeEnum]);

/**
 * Rights that nothing asked and that left the roles with spec 088. The role editor sends every right it knows, so a tab
 * from before the release still names them. Can go with the release after 1.2.0.
 */
const RETIRED_CAPABILITIES: ReadonlySet<string> = new Set(["manage_companies", "manage_assignments", "manage_billing"]);

const RoleCapabilitiesSchema = z.preprocess(
  (sent) =>
    sent !== null && typeof sent === "object"
      ? Object.fromEntries(Object.entries(sent).filter(([name]) => !RETIRED_CAPABILITIES.has(name)))
      : sent,
  z.partialRecord(CapabilityEnum, CapabilityValueSchema),
);

export const CreateRoleSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  capabilities: RoleCapabilitiesSchema,
});
export type CreateRoleInput = z.output<typeof CreateRoleSchema>;

export const UpdateRoleSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  capabilities: RoleCapabilitiesSchema.optional(),
});
export type UpdateRoleInput = z.output<typeof UpdateRoleSchema>;

// DTOs

export type RoleDTO = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  isBuiltIn: boolean;
  capabilities: Capabilities;
  memberCount: number;
  teamCount: number;
  /** In the list only: the viewer may give this role to people and teams, because it goes no further than their own rights (spec 088). */
  mayGive?: boolean;
  /** The same for taking it away. Differs for the role Owner, which nobody gives. */
  mayTake?: boolean;
  createdAt: string;
};

export type MyCapabilitiesDTO = {
  capabilities: Record<string, CapabilityValue>;
  personalRole: { id: string; name: string };
  teamRoles: Array<{ teamId: string; teamName: string; roleId: string; roleName: string }>;
};

// Role audit log

export const RoleAuditActionEnum = z.enum([
  "role_created", "role_updated", "role_deleted",
  "role_assigned_to_member", "role_assigned_to_team",
  "role_revoked_from_member", "role_revoked_from_team",
]);
export type RoleAuditAction = z.output<typeof RoleAuditActionEnum>;

export type RoleAuditLogDTO = {
  id: string;
  workspaceId: string;
  actorId: string;
  actorName: string | null;
  action: RoleAuditAction;
  targetType: "member" | "team" | "role";
  targetId: string;
  targetName: string | null;
  roleName: string | null;
  before: Record<string, boolean> | null;
  after: Record<string, boolean> | null;
  createdAt: string;
};
