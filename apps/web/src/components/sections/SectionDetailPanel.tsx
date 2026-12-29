"use client";

import { useState, useEffect } from "react";
import { X, Save, Trash2, Palette, Clock, Tag } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../../lib/api-client";
import { ViewOnly, useRights, useViewOnlyReason } from "../access/ViewOnly";
import { useToast } from "../ui/Toast";
import { DatePicker } from "../ui/DatePicker";
import { MemberPicker } from "../ui/MemberPicker";
import { BucketPicker } from "../buckets/BucketPicker";
import { TeamPicker } from "../teams/TeamPicker";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useSections } from "../../hooks/useProjects";
import { CrossEntityRelations } from "../base/CrossEntityRelations";

type SectionData = {
  id: string;
  name: string;
  color: string | null;
  isMilestone: boolean;
  parentSectionId: string | null;
  projectId: string;
  description?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  assigneeId?: string | null;
  estimateMinutes?: number | null;
  teamId?: string | null;
  workspaceId?: string;
};

type Props = {
  section: SectionData;
  onClose: () => void;
};

const dayOf = (date: string) => new Date(date).toLocaleDateString();

const COLORS = [
  "#7C6FF7", "#34D399", "#FBBF24", "#F87171", "#60A5FA",
  "#A78BFA", "#F472B6", "#FB923C", "#888884", "#2DD4BF",
];

/** Everybody who sees the project may read a section. Changing it needs the right to sections. */
export function SectionDetailPanel(props: Props) {
  const mayManage = useRights().mayManageSections(props.section.projectId);
  return (
    <ViewOnly reason={mayManage.reason}>
      <SectionPanel {...props} />
    </ViewOnly>
  );
}

function SectionPanel({ section: opened, onClose }: Props) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refusal = useViewOnlyReason();
  const isViewOnly = refusal !== undefined;
  const { data: allSections = [] } = useSections(opened.projectId);
  // What is stored now: the screen that opened the panel gave a copy, some of them without all fields.
  const section: SectionData = { ...opened, ...allSections.find((one) => one.id === opened.id) };
  const [name, setName] = useState(section.name);
  const [color, setColor] = useState(section.color ?? "#7C6FF7");
  const [description, setDescription] = useState(section.description ?? "");
  const [showColors, setShowColors] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [estimateEditing, setEstimateEditing] = useState(false);
  const [estimateDraft, setEstimateDraft] = useState(section.estimateMinutes ? String(section.estimateMinutes) : "");

  const { data: project } = useQuery({
    queryKey: ["project", section.projectId],
    queryFn: () => api.get<{ workspaceId: string }>(`/projects/${section.projectId}`),
    enabled: !!section.projectId,
  });
  const workspaceId = section.workspaceId ?? project?.workspaceId;
  const { data: members = [] } = useWorkspaceMembers(workspaceId);
  const parentSections = (allSections as Array<{ id: string; name: string; parentSectionId?: string | null }>)
    .filter((s) => !s.parentSectionId && s.id !== section.id);

  const showStored = () => {
    setName(section.name);
    setColor(section.color ?? "#7C6FF7");
    setDescription(section.description ?? "");
    setEstimateDraft(section.estimateMinutes ? String(section.estimateMinutes) : "");
  };
  useEffect(() => {
    showStored();
    setDeleteConfirm(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a stored value changed, not at every keystroke
  }, [section.id, section.name, section.color, section.description, section.estimateMinutes]);

  const updateSection = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch(`/sections/${section.id}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sections", section.projectId] });
    },
    onError: (err) => {
      showStored();
      toast("error", errorText(err, "The section could not be saved."));
    },
  });

  const deleteSection = useMutation({
    mutationFn: () => api.delete(`/sections/${section.id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sections", section.projectId] });
      onClose();
    },
    onError: (err) => toast("error", errorText(err, "The section could not be deleted.")),
  });

  const save = (patch: Record<string, unknown>) => { updateSection.mutate(patch); };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const panelWidth = typeof window !== "undefined" && window.innerWidth < 768
    ? window.innerWidth
    : Math.max(420, Math.floor((typeof window !== "undefined" ? window.innerWidth : 960) * 0.4));

  const memberData = members.map((m: Record<string, unknown>) => ({
    userId: (m as { userId: string }).userId,
    name: ((m as { user: { name: string | null } }).user?.name) ?? null,
    avatarUrl: null as string | null,
  }));

  const estimateDisplay = section.estimateMinutes
    ? (section.estimateMinutes >= 60
      ? `${Math.floor(section.estimateMinutes / 60)}h${section.estimateMinutes % 60 > 0 ? ` ${section.estimateMinutes % 60}m` : ""}`
      : `${section.estimateMinutes}m`)
    : null;

  return (
    <>
      {/* Backdrop — click outside to close. */}
      <div
        className="fixed inset-0 z-30 bg-black/30"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="fixed top-0 right-0 h-full bg-surface border-l border-border shadow-2xl z-40 flex flex-col overflow-hidden"
        style={{ width: panelWidth }}
      >
        {/* Always-visible top bar — close button never disappears on scroll. */}
        <div className="flex items-center justify-end px-3 py-2 border-b border-border bg-surface shrink-0">
          <button
            onClick={onClose}
            className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-2"
            aria-label="Close section"
          >
            <X size={18} />
          </button>
        </div>

      {/* Header */}
      <div className="p-5 border-b border-border">
        <div className="flex items-center gap-2 mb-2">
          <span className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: color }} />
          <span className="text-[10px] uppercase tracking-wider text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
            {section.isMilestone ? "Milestone" : "Section"}
          </span>
        </div>
        {refusal !== undefined && <p className="mb-2 text-xs text-text-muted">{refusal}</p>}
        <input
          value={name}
          readOnly={isViewOnly}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name !== section.name) save({ name: name.trim() }); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="text-lg font-semibold bg-transparent text-text border-b border-transparent hover:border-border focus:border-accent outline-none w-full"
        />
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Field row 1: Assignee, Due date, Start date */}
        {isViewOnly ? (
          <p className="text-sm text-text">
            {[
              memberData.find((m) => m.userId === section.assigneeId)?.name ?? (section.assigneeId ? "Somebody" : "No assignee"),
              section.dueDate ? `Due ${dayOf(section.dueDate)}` : "No due date",
              section.startDate ? `Starts ${dayOf(section.startDate)}` : "No start date",
            ].join(" · ")}
          </p>
        ) : (
        <div className="flex flex-wrap items-center gap-2">
          <MemberPicker
            members={memberData}
            projectId={section.projectId}
            workspaceId={workspaceId}
            purpose="section"
            value={section.assigneeId ?? null}
            onChange={(userId) => save({ assigneeId: userId })}
          />
          <DatePicker
            value={section.dueDate ? new Date(section.dueDate) : null}
            onChange={(date) => save({ dueDate: date?.toISOString() ?? null })}
            placeholder="Due date"
          />
          <DatePicker
            value={section.startDate ? new Date(section.startDate) : null}
            onChange={(date) => save({ startDate: date?.toISOString() ?? null })}
            placeholder="Start date"
          />
        </div>
        )}

        {/* Field row 2: Estimate, Bucket, Team */}
        <div className="flex flex-wrap items-center gap-2">
          {estimateEditing ? (
            <input
              type="number"
              value={estimateDraft}
              onChange={(e) => setEstimateDraft(e.target.value)}
              onBlur={() => { setEstimateEditing(false); save({ estimateMinutes: estimateDraft ? parseInt(estimateDraft, 10) || null : null }); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEstimateEditing(false); }}
              autoFocus
              placeholder="minutes"
              className="w-20 px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none"
            />
          ) : (
            <button type="button" disabled={isViewOnly} onClick={() => setEstimateEditing(true)} className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:bg-surface-2 rounded-md">
              <Clock size={12} />
              {estimateDisplay ?? "Estimate"}
            </button>
          )}
          <BucketPicker entityType="SECTION" entityId={section.id} compact />
          {workspaceId && (
            <TeamPicker
              workspaceId={workspaceId}
              entityType="section"
              entityId={section.id}
              currentTeamId={section.teamId ?? null}
              viewOnlyReason={refusal}
              compact
            />
          )}
        </div>

        {/* Parent section (for milestones) */}
        {section.isMilestone && (
          <div>
            <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">Parent Section</label>
            <select
              value={section.parentSectionId ?? ""}
              disabled={isViewOnly}
              onChange={(e) => save({ parentSectionId: e.target.value || null })}
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text outline-none"
            >
              <option value="">No parent</option>
              {parentSections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}

        {/* Color */}
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-2 font-medium">Color</label>
          <div className="flex flex-wrap gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                disabled={isViewOnly}
                aria-label={`Color ${c}`}
                onClick={() => { setColor(c); save({ color: c }); }}
                className={`w-7 h-7 rounded-md border-2 transition-colors ${color === c ? "border-accent" : "border-transparent hover:border-border"}`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        {/* Description */}
        <div>
          <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">Description</label>
          <textarea
            value={description}
            readOnly={isViewOnly}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => { if (description !== (section.description ?? "")) save({ description: description || null }); }}
            placeholder="Add a description..."
            rows={3}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted outline-none focus:border-accent resize-y"
          />
        </div>

        {/* Linked Data (cross-entity relations) */}
        {workspaceId && !isViewOnly && (
          <CrossEntityLinkedData entityType="section" entityId={section.id} workspaceId={workspaceId} />
        )}

        {/* Delete */}
        <div className={isViewOnly ? "hidden" : "border-t border-border pt-4"}>
          {!deleteConfirm ? (
            <button
              type="button"
              onClick={() => setDeleteConfirm(true)}
              className="flex items-center gap-2 text-sm text-danger hover:text-danger/80"
            >
              <Trash2 size={14} />
              Delete {section.isMilestone ? "milestone" : "section"}
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-danger">This will move all tasks to the default section. Are you sure?</p>
              <div className="flex gap-2">
                <button type="button" onClick={() => deleteSection.mutate()} className="px-3 py-1.5 text-xs bg-danger text-white rounded hover:bg-danger/80">Delete</button>
                <button type="button" onClick={() => setDeleteConfirm(false)} className="px-3 py-1.5 text-xs text-text-muted hover:text-text">Cancel</button>
              </div>
            </div>
          )}
        </div>
      </div>
      </div>
    </>
  );
}

function CrossEntityLinkedData({ entityType, entityId, workspaceId }: { entityType: string; entityId: string; workspaceId: string }) {
  const { data: fields } = useQuery({
    queryKey: ["crossEntityFields", entityType, workspaceId],
    queryFn: async () => {
      const allFields = await api.get<Array<{ id: string; name: string; type: string; config: Record<string, unknown> }>>(`/workspaces/${workspaceId}/base-tables/system-fields?entityType=${entityType}`);
      return allFields
        .filter((f) => f.type === "relation")
        .map((f) => ({
          id: f.id,
          name: f.name,
          config: f.config as { targetTableId: string; inverseFieldId?: string },
        }));
    },
    enabled: !!workspaceId,
  });

  if (!fields || fields.length === 0) return null;

  return (
    <div className="space-y-3">
      <h3 className="text-[10px] uppercase tracking-wide text-text-muted font-medium">Linked Data</h3>
      {fields.map((f) => (
        <CrossEntityRelations
          key={f.id}
          entityType={entityType}
          entityId={entityId}
          workspaceId={workspaceId}
          fieldId={f.config.inverseFieldId ?? f.id}
          fieldName={f.name}
          sourceTableId={f.config.targetTableId}
          sourceTableName={f.name}
        />
      ))}
    </div>
  );
}
