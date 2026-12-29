"use client";

import { useCallback, useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Settings,
  Save,
  Trash2,
  Loader2,
  Palette,
  Users,
  UserPlus,
  X,
  AlertTriangle,
  ArrowLeft,
  LayoutGrid,
  Crown,
  Shield,
  User,
} from "lucide-react";
import { personName } from "../../../../../../src/lib/person-name";
import { ApiError, api, errorText } from "../../../../../../src/lib/api-client";
import { changeErrorText, confirmAccessLoss, withConfirmation } from "../../../../../../src/lib/access-loss";
import { TeamPicker } from "../../../../../../src/components/teams/TeamPicker";
import { BucketPicker } from "../../../../../../src/components/buckets/BucketPicker";
import { CrossEntityRelations } from "../../../../../../src/components/base/CrossEntityRelations";
import { MarkdownField } from "../../../../../../src/components/ui/MarkdownField";
import { EntityCalendarLinker } from "../../../../../../src/components/calendar/EntityCalendarLinker";
import { ProjectDocumentEditor } from "../../../../../../src/components/projects/ProjectDocumentEditor";
import { AssignedToCard } from "../../../../../../src/components/assignments/AssignedToCard";
import { useWorkspaceBySlug } from "../../../../../../src/hooks/useWorkspace";
import { ViewOnly, useRights } from "../../../../../../src/components/access/ViewOnly";
import { useToast } from "../../../../../../src/components/ui/Toast";
import { Markdown } from "../../../../../../src/components/ui/Markdown";
import { ProjectDocumentSections } from "../../../../../../src/components/projects/ProjectDocumentSections";
import { EmptyState } from "../../../../../../src/components/ui/EmptyState";
import { AlsoSeeProject } from "../../../../../../src/components/access/AlsoSeeProject";
import { useAddProjectMember, useMayChangeProjectOwner, useMayManageProjectMembers, useMayOpenProjectSettings, useProjectMembers, useProjectPeople } from "../../../../../../src/hooks/useProjectPeople";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

type Project = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  status: string;
  defaultView: string;
  workspaceId: string;
  createdAt: string;
  startDate: string | null;
  endDate: string | null;
  /** Server-computed: MAX(task.dueDate) across the project's non-deleted tasks. */
  forecastDueDate: string | null;
  assignedToCompanyId: string | null;
};

type WorkspaceMember = {
  id: string;
  userId: string;
  role: string;
  user: { id: string; name: string | null; email: string; avatarUrl: string | null };
};

const COLORS = [
  "#7C6FF7", "#60A5FA", "#34D399", "#FBBF24", "#F87171",
  "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8",
  "#E879F9", "#38BDF8", "#4ADE80", "#FCD34D", "#FB7185",
];

const VIEWS = [
  { value: "BOARD", label: "Board" },
  { value: "LIST", label: "List" },
  { value: "TABLE", label: "Table" },
  { value: "TIMELINE", label: "Timeline" },
  { value: "CALENDAR", label: "Calendar" },
];

const ROLES = [
  { value: "OWNER", label: "Owner", icon: Crown, color: "text-warning" },
  { value: "ADMIN", label: "Admin", icon: Shield, color: "text-accent" },
  { value: "MEMBER", label: "Member", icon: User, color: "text-text-muted" },
  { value: "GUEST", label: "Guest", icon: User, color: "text-text-muted" },
];

const OWNER_OUT_OF_REACH = "Only an owner of the project, or somebody who manages members, can change its owner.";

type PageProps = { params: Promise<{ workspaceSlug: string; projectId: string }> };

export default function ProjectSettingsPage(props: PageProps) {
  const { projectId } = use(props.params);
  const rights = useRights();
  const { data: project } = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.get<Project>(`/projects/${projectId}`),
  });
  const mayOpen = useMayOpenProjectSettings(projectId, project);
  if (mayOpen === undefined) return <Loading />;
  return mayOpen ? (
    <ProjectSettings {...props} />
  ) : (
    <EmptyState
      icon={<Settings size={40} strokeWidth={1.5} aria-hidden />}
      title="You can view this project"
      description={rights.isGuest ? "Guests cannot change a project or its settings." : rights.mayEditProject(projectId).reason ?? ""}
    />
  );
}

function Loading() {
  return (
    <div className="flex items-center justify-center h-full">
      <Loader2 size={24} className="animate-spin text-text-muted" />
    </div>
  );
}

/** Each card asks its own right: somebody who only manages the members reads the rest. */
function ProjectSettings(props: PageProps) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const rights = useRights();
  const mayEdit = rights.mayEditProject(params.projectId);
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);

  const { data: project, isLoading } = useQuery({
    queryKey: ["project", params.projectId],
    queryFn: () => api.get<Project>(`/projects/${params.projectId}`),
  });

  const { data: projectMembers = [] } = useProjectMembers(params.projectId);
  const canManageMembers = useMayManageProjectMembers(params.projectId, project?.workspaceId);
  const mayChangeOwner = useMayChangeProjectOwner(params.projectId, project?.workspaceId);
  const sees = useProjectPeople(canManageMembers ? params.projectId : undefined);
  const refetchMembers = () => {
    // Whose project it is decides about "own" and "team".
    void qc.invalidateQueries({ queryKey: ["myCapabilities"] });
    void qc.invalidateQueries({ queryKey: ["projectMembers", params.projectId] });
    void qc.invalidateQueries({ queryKey: ["projectPeople", params.projectId] });
  };

  const { data: wsMembers = [] } = useQuery({
    queryKey: ["workspaceMembers", project?.workspaceId],
    queryFn: () =>
      api.get<WorkspaceMember[]>(`/workspaces/${project!.workspaceId}/members`),
    enabled: !!project?.workspaceId,
  });

  type CrossEntityField = { id: string; name: string; config: { targetTableId: string; inverseFieldId?: string; targetType?: string } };
  const { data: crossEntityFields } = useQuery({
    queryKey: ["crossEntityFields", "project", project?.workspaceId],
    queryFn: async () => {
      const allFields = await api.get<Array<{ id: string; name: string; type: string; tableId: string; config: Record<string, unknown> }>>(`/workspaces/${project!.workspaceId}/base-tables/system-fields?entityType=project`);
      return allFields
        .filter((f) => f.type === "relation")
        .map((f) => ({
          id: f.id,
          name: f.name,
          config: f.config as CrossEntityField["config"],
        }));
    },
    enabled: !!project?.workspaceId,
  });

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState("#7C6FF7");
  const [defaultView, setDefaultView] = useState("BOARD");
  const [deadline, setDeadline] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);

  const showStored = useCallback(() => {
    if (project) {
      setName(project.name);
      setDescription(project.description ?? "");
      setColor(project.color ?? "#7C6FF7");
      setDefaultView(project.defaultView ?? "BOARD");
      setDeadline(project.endDate ? project.endDate.slice(0, 10) : "");
    }
  }, [project]);
  useEffect(showStored, [showStored]);

  const updateMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch(`/projects/${params.projectId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["project", params.projectId] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/projects/${params.projectId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["projects"] });
      router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects`);
    },
    onError: (err) => toast("error", errorText(err, "The project could not be deleted.")),
  });

  const addMemberMutation = useAddProjectMember(params.projectId);

  const updateRoleMutation = useMutation({
    mutationFn: (data: { memberId: string; role: string }) =>
      api.patch(`/projects/${params.projectId}/members/${data.memberId}`, { role: data.role }),
    onSuccess: refetchMembers,
  });

  const removeMemberMutation = useMutation({
    mutationFn: (memberId: string) =>
      confirmAccessLoss((confirmation) =>
        api.delete(withConfirmation(`/projects/${params.projectId}/members/${memberId}`, confirmation)),
      ),
    onSuccess: refetchMembers,
  });

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateMutation.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        color,
        defaultView,
        // Send explicit null to clear, ISO date string when set.
        endDate: deadline ? new Date(deadline + "T00:00:00.000Z").toISOString() : null,
      });
    } catch (err) {
      // Refused: the stored values stand there again. After another failure the text stays, to save it once more.
      if (err instanceof ApiError && err.status === 403) showStored();
      toast("error", errorText(err, "The project could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  const existingUserIds = new Set(projectMembers.map((m) => m.userId));
  const availableToAdd = wsMembers.filter((m) => !existingUserIds.has(m.userId));

  const memberMutationError = changeErrorText(
    addMemberMutation.error ?? updateRoleMutation.error ?? removeMemberMutation.error,
    "Could not update project members.",
  );

  if (isLoading || !project) return <Loading />;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-2xl mx-auto px-6 py-8 space-y-6">
        {/* Header */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${params.projectId}`)}
            className="p-1.5 text-text-muted hover:text-text hover:bg-surface-2 rounded-md transition-colors"
          >
            <ArrowLeft size={18} />
          </button>
          <Settings size={20} className="text-accent" />
          <h1 className="text-xl font-semibold text-text">Project Settings</h1>
        </div>

        {/* General */}
        <section className="rounded-lg border border-border bg-surface">
          <div className="px-5 py-4 border-b border-border">
            <h2 className="text-sm font-medium text-text">General</h2>
            {mayEdit.reason && <p className="text-xs text-text-muted mt-1">{mayEdit.reason}</p>}
          </div>
          <div className="p-5 space-y-4">
            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                Project Name
              </label>
              <input
                type="text"
                value={name}
                readOnly={!mayEdit.allowed}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                Description
              </label>
              {mayEdit.allowed ? (
                <MarkdownField
                  value={description}
                  onChange={setDescription}
                  placeholder="What is this project about? Markdown supported — headings, lists, **bold**, [links](https://…), tables …"
                  rows={3}
                />
              ) : (
                <div className="text-sm text-text">{description ? <Markdown source={description} /> : "No description"}</div>
              )}
            </div>

            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                <Palette size={12} className="inline mr-1" />
                Color
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={!mayEdit.allowed}
                    aria-label={`Color ${c}`}
                    onClick={() => setColor(c)}
                    className={`w-7 h-7 rounded-md border-2 transition-all ${
                      color === c ? "border-white scale-110" : "border-transparent hover:scale-105"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
                <input
                  type="color"
                  value={color}
                  disabled={!mayEdit.allowed}
                  onChange={(e) => setColor(e.target.value)}
                  className="w-7 h-7 rounded-md border border-border cursor-pointer bg-transparent"
                  title="Custom color"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                <LayoutGrid size={12} className="inline mr-1" />
                Default View
              </label>
              <select
                value={defaultView}
                disabled={!mayEdit.allowed}
                onChange={(e) => setDefaultView(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent"
              >
                {VIEWS.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Deadline + computed forecast */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                  Deadline
                </label>
                <input
                  type="date"
                  value={deadline}
                  disabled={!mayEdit.allowed}
                  onChange={(e) => setDeadline(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent"
                />
                <p className="text-[11px] text-text-muted mt-1">Your committed target — saved when you click Save changes.</p>
              </div>
              <div>
                <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                  Forecast due date
                </label>
                <div className="w-full px-3 py-2 text-sm bg-surface-2 border border-border rounded-md text-text/80 tabular-nums">
                  {project.forecastDueDate
                    ? new Date(project.forecastDueDate).toLocaleDateString()
                    : <span className="text-text-muted">No dated tasks yet</span>}
                </div>
                {project.forecastDueDate && project.endDate && (
                  <p
                    className={`text-[11px] mt-1 ${
                      new Date(project.forecastDueDate) > new Date(project.endDate)
                        ? "text-danger"
                        : "text-success"
                    }`}
                  >
                    {new Date(project.forecastDueDate) > new Date(project.endDate)
                      ? `Latest task is ${Math.ceil((new Date(project.forecastDueDate).getTime() - new Date(project.endDate).getTime()) / (1000 * 60 * 60 * 24))} day(s) past deadline`
                      : "On track — latest task lands before deadline"}
                  </p>
                )}
                <p className="text-[11px] text-text-muted mt-1">Computed live as the latest task due date in this project.</p>
              </div>
            </div>

            {/* Team (workspace-level) */}
            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                <Users size={12} className="inline mr-1" />
                Team
              </label>
              {project && (
                <TeamPicker
                  workspaceId={project.workspaceId}
                  entityType="project"
                  entityId={project.id}
                  currentTeamId={(project as Record<string, unknown>)["teamId"] as string ?? null}
                  viewOnlyReason={mayEdit.reason}
                />
              )}
            </div>

            {/* Bucket (private per-user) */}
            <div>
              <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-1.5 block">
                Bucket (private)
              </label>
              {project && (
                <BucketPicker entityType="PROJECT" entityId={project.id} />
              )}
            </div>

            {/* Sub-calendar memberships — drives master-calendar filtering */}
            {project && (
              <div>
                <EntityCalendarLinker
                  workspaceId={project.workspaceId}
                  entityType="PROJECT"
                  entityId={project.id}
                  canEdit={mayEdit.allowed}
                />
              </div>
            )}

            {mayEdit.allowed && <div className="flex items-center gap-3 pt-2">
              <button
                onClick={handleSave}
                disabled={saving || !name.trim()}
                className="flex items-center gap-2 px-4 py-1.5 text-sm font-medium bg-accent hover:bg-accent-hover text-white rounded-md transition-colors disabled:opacity-50"
              >
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Changes
              </button>
              {saved && <span className="text-xs text-success">Saved!</span>}
            </div>}
          </div>
        </section>

        {/* Members */}
        <section className="rounded-lg border border-border bg-surface">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-text flex items-center gap-2">
                <Users size={14} />
                Project Members ({projectMembers.length})
              </h2>
              <p className="text-xs text-text-muted mt-0.5">
                Manage who has access to this project and their roles.
              </p>
            </div>
            {canManageMembers && (
              <button
                type="button"
                onClick={() => setAddMemberOpen(!addMemberOpen)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
              >
                <UserPlus size={13} />
                Add Member
              </button>
            )}
          </div>

          {memberMutationError && (
            <div role="alert" className="px-5 py-2.5 border-b border-danger/20 bg-danger/10 text-xs text-danger">
              {memberMutationError}
            </div>
          )}

          {/* Add member panel */}
          {canManageMembers && addMemberOpen && (
            <div className="px-5 py-3 border-b border-border bg-surface-2/50">
              <p className="text-xs text-text-muted mb-2">
                Select a workspace member to add to this project:
              </p>
              {availableToAdd.length === 0 ? (
                <p className="text-xs text-text-muted italic">
                  All workspace members are already in this project.
                </p>
              ) : (
                <div className="space-y-1 max-h-48 overflow-y-auto">
                  {availableToAdd.map((m) => (
                    <button
                      key={m.userId}
                      type="button"
                      onClick={() => addMemberMutation.mutate({ userId: m.userId, role: "MEMBER" }, { onSuccess: () => setAddMemberOpen(false) })}
                      disabled={addMemberMutation.isPending}
                      className="w-full flex items-center gap-3 px-3 py-2 rounded-md hover:bg-surface-2 transition-colors text-left"
                    >
                      {m.user.avatarUrl ? (
                        <img src={m.user.avatarUrl} alt="" className="w-7 h-7 rounded-full" />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-surface-2 flex items-center justify-center text-xs font-medium text-text-muted">
                          {personName(m.user)[0]?.toUpperCase()}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-text truncate">{personName(m.user)}</div>
                        <div className="text-xs text-text-muted">{m.user.email}</div>
                      </div>
                      <span className="text-xs text-accent">+ Add</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Member list */}
          <div className="divide-y divide-border/50">
            {projectMembers.map((m) => {
              const roleCfg = ROLES.find((r) => r.value === m.role) ?? ROLES[2]!;
              const RoleIcon = roleCfg.icon;
              const ownerOutOfReach = m.role === "OWNER" && !mayChangeOwner;
              return (
                <div key={m.id} className="flex items-center gap-3 px-5 py-3">
                  {m.user.avatarUrl ? (
                    <img src={m.user.avatarUrl} alt="" className="w-8 h-8 rounded-full" />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-surface-2 flex items-center justify-center text-xs font-medium text-text-muted">
                      {personName(m.user)[0]?.toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-text truncate">{personName(m.user)}</div>
                    <div className="text-xs text-text-muted">{m.user.email}</div>
                    {sees.has(m.userId) && sees.get(m.userId)?.sees !== "project" && (
                      <div className="text-xs text-warning">Cannot open this project, because their role shows no projects.</div>
                    )}
                  </div>

                  {canManageMembers ? (
                    <>
                      {/* Role selector */}
                      <select
                        value={m.role}
                        aria-label={`Role for ${personName(m.user)}`}
                        disabled={updateRoleMutation.isPending || ownerOutOfReach}
                        title={ownerOutOfReach ? OWNER_OUT_OF_REACH : undefined}
                        onChange={(e) => updateRoleMutation.mutate({ memberId: m.id, role: e.target.value })}
                        className="px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none focus:border-accent disabled:opacity-50"
                      >
                        {ROLES.map((r) => (
                          <option key={r.value} value={r.value} disabled={r.value === "OWNER" && !mayChangeOwner}>{r.label}</option>
                        ))}
                      </select>

                      {/* Remove button */}
                      <button
                        type="button"
                        onClick={() => removeMemberMutation.mutate(m.id)}
                        disabled={removeMemberMutation.isPending || ownerOutOfReach}
                        className="p-1 text-text-muted hover:text-danger rounded transition-colors disabled:opacity-50"
                        title={ownerOutOfReach ? OWNER_OUT_OF_REACH : "Remove from project"}
                        aria-label={`Remove ${personName(m.user)} from project`}
                      >
                        <X size={14} />
                      </button>
                    </>
                  ) : (
                    <span className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-surface-2 border border-border ${roleCfg.color}`}>
                      <RoleIcon size={12} />
                      {roleCfg.label}
                    </span>
                  )}
                </div>
              );
            })}
            {projectMembers.length === 0 && (
              <div className="px-5 py-6 text-center text-sm text-text-muted">
                {canManageMembers
                  ? 'No members added yet. Click "Add Member" to assign workspace members to this project.'
                  : "No members added yet."}
              </div>
            )}
          </div>
          {canManageMembers && (
            <AlsoSeeProject people={sees.values()} memberIds={new Set(projectMembers.map((m) => m.userId))} />
          )}
        </section>

        {/* Project Document (PMO) */}
        <section className="rounded-lg border border-border bg-surface">
          <div className="px-5 py-4 border-b border-border">
            <h2 className="text-sm font-medium text-text">Project Document</h2>
            <p className="text-xs text-text-muted mt-1">
              PMO-style sections describing this project. Saved here, displayed read-only on the project home.
            </p>
          </div>
          <div className="p-5">
            {mayEdit.allowed ? <ProjectDocumentEditor projectId={params.projectId} /> : <ProjectDocumentSections projectId={params.projectId} />}
          </div>
        </section>

        {/* Assigned-to Company */}
        {project && (
          <AssignedToCard
            workspaceCompanyId={workspace?.companyId ?? null}
            value={project.assignedToCompanyId}
            disabled={!mayEdit.allowed}
            onSave={async (next) => {
              await updateMutation.mutateAsync({ assignedToCompanyId: next });
            }}
          />
        )}

        {/* Cross-Entity Relations */}
        {crossEntityFields && crossEntityFields.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-medium text-text">Linked Data</h2>
            {crossEntityFields.map((f) => (
              <ViewOnly key={f.id} reason={mayEdit.reason}>
                <CrossEntityRelations
                  entityType="project"
                  entityId={params.projectId}
                  workspaceId={project!.workspaceId}
                  fieldId={f.config.inverseFieldId ?? f.id}
                  fieldName={f.name}
                  sourceTableId={f.config.targetTableId}
                  sourceTableName={f.name}
                />
              </ViewOnly>
            ))}
          </section>
        )}

        {/* Danger Zone */}
        {rights.mayDeleteProject(params.projectId).allowed && (
        <section className="rounded-lg border border-danger/30 bg-danger/5">
          <div className="px-5 py-4 border-b border-danger/20">
            <h2 className="text-sm font-medium text-danger flex items-center gap-2">
              <AlertTriangle size={14} />
              Danger Zone
            </h2>
          </div>
          <div className="p-5">
            <p className="text-sm text-text-muted mb-3">
              Deleting a project will soft-delete it and all its tasks. It can be recovered within 30 days.
            </p>
            {!deleteConfirm ? (
              <button
                onClick={() => setDeleteConfirm(true)}
                className="flex items-center gap-2 px-4 py-1.5 text-sm font-medium text-danger border border-danger/40 rounded-md hover:bg-danger/10 transition-colors"
              >
                <Trash2 size={14} />
                Delete Project
              </button>
            ) : (
              <div className="flex items-center gap-3">
                <button
                  onClick={() => deleteMutation.mutate()}
                  disabled={deleteMutation.isPending}
                  className="flex items-center gap-2 px-4 py-1.5 text-sm font-medium bg-danger text-white rounded-md hover:bg-danger/90 transition-colors disabled:opacity-50"
                >
                  {deleteMutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  Confirm Delete
                </button>
                <button
                  onClick={() => setDeleteConfirm(false)}
                  className="text-sm text-text-muted hover:text-text transition-colors"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </section>
        )}
      </div>
    </div>
  );
}
