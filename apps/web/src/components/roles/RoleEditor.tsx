"use client";

import { Fragment, useState, useEffect, useId } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Shield,
  ChevronDown,
  ChevronRight,
  ArrowLeft,
  Loader2,
  Save,
} from "lucide-react";
import { useRole, useCreateRole, useUpdateRole } from "../../hooks/useRoles";
import {
  CAPABILITY_NAMES,
  SCOPED_CAPABILITIES,
  normalizeCapabilities,
  scopeChoices,
  type Capability,
  type Capabilities,
  type CapabilityValue,
  type CapabilityScope,
  type CreateRoleInput,
  type UpdateRoleInput,
  capabilityToBool,
  capabilityToScope,
  capabilityName,
} from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { changeErrorText } from "../../lib/access-loss";
import { PROJECT_ACCESS_HELP, PROJECT_SCOPE_WORDS, assignedTasksNote } from "../../lib/project-scope-words";

type RoleEditorProps = {
  workspaceId: string;
  workspaceSlug: string;
  roleId?: string;
};

type CategoryDef = { label: string; capabilities: Capability[] };

const CATEGORIES: CategoryDef[] = [
  {
    label: "Projects & Tasks",
    capabilities: [
      "view_projects", "create_projects", "edit_projects", "delete_projects",
      "create_tasks", "edit_tasks", "delete_tasks", "manage_sections",
    ],
  },
  {
    label: "Members & Teams",
    capabilities: ["view_members", "invite_members", "manage_members", "manage_teams"],
  },
  {
    label: "Routines",
    capabilities: ["view_routines", "create_routines", "manage_routines"],
  },
  {
    label: "Processes",
    capabilities: [
      "view_processes", "create_processes", "edit_processes", "delete_processes",
      "manage_processes", "manage_process_status", "trigger_processes", "act_on_process_stages",
    ],
  },
  {
    label: "Forms",
    capabilities: ["view_forms", "create_forms", "edit_forms", "delete_forms", "submit_forms", "manage_form_submissions"],
  },
  {
    label: "Formulas",
    capabilities: ["view_formulas", "create_formulas", "edit_formulas", "delete_formulas"],
  },
  {
    label: "Reports & Analytics",
    capabilities: ["view_reports", "create_reports", "manage_reports"],
  },
  {
    label: "Integrations & Automation",
    capabilities: ["manage_integrations", "manage_workflows", "use_mcp_tools"],
  },
  {
    label: "Administration",
    capabilities: ["access_settings", "manage_roles", "view_audit_log", "manage_deleted_items"],
  },
];

const SCOPE_LABELS: Record<CapabilityScope, string> = {
  none: "None",
  own: "Own only",
  team: "Team",
  workspace: "Workspace",
};

/** "View Projects" asks who was added to a project, not who made it, so it says so in its own words. */
function scopeLabel(cap: Capability, scope: CapabilityScope): string {
  return cap === "view_projects" ? PROJECT_SCOPE_WORDS[scope] : SCOPE_LABELS[scope];
}

function ViewProjectsNote({ id, scope }: { id: string; scope: CapabilityScope }) {
  const note = assignedTasksNote(scope);
  return (
    <p id={id} className="px-2 pb-2 text-xs text-text-muted">
      {note && `${note} `}
      <Link href={PROJECT_ACCESS_HELP} target="_blank" className="text-accent hover:text-accent-hover">
        Who can see a project
      </Link>
    </p>
  );
}

const EMPTY_CAPS: Capabilities = Object.fromEntries(
  CAPABILITY_NAMES.map((c) => [c, SCOPED_CAPABILITIES.has(c) ? ("none" as const) : false]),
) as Capabilities;

function isScoped(cap: string): boolean {
  return SCOPED_CAPABILITIES.has(cap);
}

function countEnabled(caps: Capability[], values: Capabilities): number {
  return caps.filter((c) => capabilityToBool(values[c])).length;
}

export default function RoleEditor({ workspaceId, workspaceSlug, roleId }: RoleEditorProps) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const isEdit = !!roleId;
  const viewProjectsNoteId = useId();
  const submitFormsNoteId = useId();
  const { data: existingRole, isLoading: roleLoading } = useRole(workspaceId, roleId);
  const createMutation = useCreateRole(workspaceId);
  const updateMutation = useUpdateRole(workspaceId);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [capabilities, setCapabilities] = useState<Capabilities>({ ...EMPTY_CAPS });
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(CATEGORIES.map((c) => c.label)),
  );
  const [error, setError] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (isEdit && existingRole && !seeded) {
      setName(existingRole.name);
      setDescription(existingRole.description ?? "");
      setCapabilities(normalizeCapabilities({ ...EMPTY_CAPS, ...existingRole.capabilities }));
      setSeeded(true);
    }
  }, [isEdit, existingRole, seeded]);

  // Invitations find the built-in roles by their name, so the server keeps it.
  const isBuiltIn = isEdit && existingRole?.isBuiltIn === true;
  const isOwnerRole = isBuiltIn && existingRole.name === "Owner";

  const toggleCategory = (label: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const setCap = (cap: Capability, val: CapabilityValue) => {
    if (isOwnerRole) return;
    setCapabilities((prev) => ({ ...prev, [cap]: val }));
  };

  const toggleBoolCap = (cap: Capability) => {
    if (isOwnerRole) return;
    setCapabilities((prev) => ({ ...prev, [cap]: !capabilityToBool(prev[cap]) }));
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;

  const handleSave = () => {
    if (!name.trim()) {
      setError("Role name is required.");
      return;
    }
    setError(null);

    if (isEdit && roleId) {
      const patch: UpdateRoleInput = {
        ...(isBuiltIn ? {} : { name: name.trim() }),
        ...(description.trim() ? { description: description.trim() } : {}),
        capabilities,
      };
      updateMutation.mutate(
        { roleId, patch },
        {
          onSuccess: () => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles`),
          onError: (err) => setError(changeErrorText(err, "Failed to update role.")),
        },
      );
    } else {
      const payload: CreateRoleInput = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        capabilities,
      };
      createMutation.mutate(payload, {
        onSuccess: () => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles`),
        onError: (err) => setError(err instanceof Error ? err.message : "Failed to create role."),
      });
    }
  };

  if (isEdit && roleLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles`)}
            className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            title="Back to roles"
          >
            <ArrowLeft size={18} />
          </button>
          <Shield size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">
            {isEdit ? "Edit Role" : "Create Role"}
          </h1>
        </div>
        {!isOwnerRole && (
          <button
            onClick={handleSave}
            disabled={isSaving || !name.trim()}
            className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {isEdit ? "Save changes" : "Create role"}
          </button>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {isOwnerRole && (
          <div className="px-4 py-3 rounded-lg border border-accent/30 bg-accent/5 text-sm text-accent">
            Owner role cannot be modified. All capabilities are always enabled at workspace level.
          </div>
        )}

        {error && (
          <div className="px-4 py-3 rounded-lg border border-danger/30 bg-danger/5 text-sm text-danger">
            {error}
          </div>
        )}

        {/* Scope legend */}
        <div className="rounded-lg border border-border bg-surface p-4">
          <h3 className="text-xs font-medium text-text-muted mb-2">Scope Levels</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-text-muted">
            <div><span className="font-medium text-text">None</span> — No access</div>
            <div><span className="font-medium text-text">Own</span> — Only content you created</div>
            <div><span className="font-medium text-text">Team</span> — Content in your teams</div>
            <div><span className="font-medium text-text">Workspace</span> — All content</div>
          </div>
          <p className="mt-2 text-xs text-text-muted">
            For View Projects, it counts who was added to a project. Its choices say what they open.
          </p>
        </div>

        {/* Name & Description */}
        <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
          <div>
            {isBuiltIn ? (
              <>
                <p className="text-xs font-medium text-text-muted mb-1.5">Role name</p>
                <p className="text-sm text-text">{name}</p>
                <p className="mt-1 text-xs text-text-muted">The name of a built-in role cannot be changed.</p>
              </>
            ) : (
              <>
                <label htmlFor="role-name" className="block text-xs font-medium text-text-muted mb-1.5">Role name</label>
                <input
                  id="role-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Project Lead"
                  className="w-full px-3 py-2 rounded-md border border-border bg-surface-2 text-text text-sm placeholder-text-muted focus:outline-none focus:border-accent"
                />
              </>
            )}
          </div>
          <div>
            <label htmlFor="role-description" className="block text-xs font-medium text-text-muted mb-1.5">Description</label>
            <textarea
              id="role-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={isOwnerRole}
              placeholder="Describe what this role is for..."
              rows={3}
              className="w-full px-3 py-2 rounded-md border border-border bg-surface-2 text-text text-sm placeholder-text-muted focus:outline-none focus:border-accent resize-none disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        {/* Capability controls */}
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-text">Capabilities</h2>
          {CATEGORIES.map((category) => {
            const isExpanded = expandedCategories.has(category.label);
            const enabled = countEnabled(category.capabilities, capabilities);

            return (
              <div key={category.label} className="rounded-lg border border-border bg-surface overflow-hidden">
                <button
                  onClick={() => toggleCategory(category.label)}
                  className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-surface-2/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    {isExpanded ? (
                      <ChevronDown size={14} className="text-text-muted" />
                    ) : (
                      <ChevronRight size={14} className="text-text-muted" />
                    )}
                    <span className="text-sm font-medium text-text">{category.label}</span>
                  </div>
                  <span className="text-xs text-text-muted">
                    {enabled}/{category.capabilities.length}
                  </span>
                </button>

                {isExpanded && (
                  <div className="border-t border-border px-4 py-2 space-y-1">
                    {category.capabilities.map((cap) =>
                      isScoped(cap) ? (
                        <Fragment key={cap}>
                          <div
                            className={`flex items-center justify-between py-2 px-2 rounded-md transition-colors ${
                              isOwnerRole ? "opacity-50" : ""
                            }`}
                          >
                            <span className="text-sm text-text">{capabilityName(cap)}</span>
                            <select
                              value={capabilityToScope(capabilities[cap])}
                              onChange={(e) => setCap(cap, e.target.value as CapabilityScope)}
                              disabled={isOwnerRole}
                              aria-label={`${capabilityName(cap)} scope`}
                              aria-describedby={cap === "view_projects" ? viewProjectsNoteId : cap === "submit_forms" ? submitFormsNoteId : undefined}
                              className="px-2 py-1 text-xs rounded border border-border bg-surface-2 text-text focus:outline-none focus:border-accent disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {scopeChoices(cap).map((scope) => (
                                <option key={scope} value={scope}>
                                  {scopeLabel(cap, scope)}
                                </option>
                              ))}
                            </select>
                          </div>
                          {cap === "view_projects" && (
                            <ViewProjectsNote id={viewProjectsNoteId} scope={capabilityToScope(capabilities[cap])} />
                          )}
                          {cap === "submit_forms" && (
                            <p id={submitFormsNoteId} className="px-2 pb-2 text-xs text-text-muted">
                              Guests, and roles without &quot;{capabilityName("view_forms")}&quot;, fill in only the forms that are shared with them.
                            </p>
                          )}
                        </Fragment>
                      ) : (
                        <label
                          key={cap}
                          className={`flex items-center justify-between py-2 px-2 rounded-md transition-colors ${
                            isOwnerRole ? "opacity-50 cursor-not-allowed" : "hover:bg-surface-2/50 cursor-pointer"
                          }`}
                        >
                          <span className="text-sm text-text">{capabilityName(cap)}</span>
                          <div className="relative">
                            <input
                              type="checkbox"
                              checked={capabilityToBool(capabilities[cap])}
                              onChange={() => toggleBoolCap(cap)}
                              disabled={isOwnerRole}
                              className="sr-only peer"
                            />
                            <div className="w-9 h-5 rounded-full bg-border peer-checked:bg-accent transition-colors" />
                            <div className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-text-muted peer-checked:bg-white peer-checked:translate-x-4 transition-all" />
                          </div>
                        </label>
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
