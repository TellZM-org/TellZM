"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { personName } from "../../lib/person-name";
import { useProjects } from "../../hooks/useProjects";
import { useTeams, useTeam } from "../../hooks/useTeams";
import { useCreateProcessTemplate, type ProcessTemplate } from "../../hooks/useProcessTemplates";
import { ApiError } from "../../lib/api-client";

type MarkAsProcessWizardProps = {
  workspaceId: string;
  open: boolean;
  onClose: () => void;
  defaultProjectId?: string;
};

const CADENCE_OPTIONS: Array<{ value: ProcessTemplate["cadence"]; label: string; defaultSlaHours: number }> = [
  { value: "AD_HOC", label: "Ad-hoc", defaultSlaHours: 168 },
  { value: "DAILY", label: "Daily", defaultSlaHours: 24 },
  { value: "WEEKLY", label: "Weekly", defaultSlaHours: 168 },
  { value: "MONTHLY", label: "Monthly", defaultSlaHours: 720 },
  { value: "EVENT_TRIGGERED", label: "Event-triggered", defaultSlaHours: 48 },
  { value: "FIXED_TURNAROUND", label: "Fixed turnaround", defaultSlaHours: 48 },
];

export function MarkAsProcessWizard({
  workspaceId,
  open,
  onClose,
  defaultProjectId,
}: MarkAsProcessWizardProps) {
  const { data: projects } = useProjects(workspaceId);
  const { data: teams } = useTeams(workspaceId);
  const create = useCreateProcessTemplate(workspaceId);

  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [cadence, setCadence] = useState<ProcessTemplate["cadence"]>("WEEKLY");
  const [cadenceFreeText, setCadenceFreeText] = useState("");
  const [ownerTeamId, setOwnerTeamId] = useState("");
  const [responsibleUserId, setResponsibleUserId] = useState("");
  const [slaHours, setSlaHours] = useState(168);
  const [error, setError] = useState<string | null>(null);

  const { data: ownerTeam } = useTeam(ownerTeamId || undefined);

  // Reset on open
  useEffect(() => {
    if (open) {
      setProjectId(defaultProjectId ?? "");
      setCadence("WEEKLY");
      setCadenceFreeText("");
      setOwnerTeamId("");
      setResponsibleUserId("");
      setSlaHours(168);
      setError(null);
    }
  }, [open, defaultProjectId]);

  // When cadence changes, snap slaHours to its default if user hasn't customized
  const currentCadenceDefault = useMemo(
    () => CADENCE_OPTIONS.find((c) => c.value === cadence)?.defaultSlaHours ?? 168,
    [cadence],
  );

  // When team changes, reset responsible user to the first member
  useEffect(() => {
    if (ownerTeam?.members?.length) {
      const stillValid = ownerTeam.members.some((m) => m.userId === responsibleUserId);
      if (!stillValid) setResponsibleUserId(ownerTeam.members[0]!.userId);
    } else {
      setResponsibleUserId("");
    }
  }, [ownerTeam, responsibleUserId]);

  const canSubmit = projectId && ownerTeamId && responsibleUserId && slaHours >= 1 && !create.isPending;

  const submit = async () => {
    setError(null);
    try {
      await create.mutateAsync({
        projectId,
        cadence,
        cadenceFreeText: cadenceFreeText.trim() || undefined,
        ownerTeamId,
        responsibleUserId,
        slaHours,
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Failed to mark project as process");
      }
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50 p-6 max-h-[90vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-text">
              Mark a project as a process
            </Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={18} />
            </button>
          </div>

          <Dialog.Description className="text-xs text-text-muted mb-4">
            Promote an existing project to a reusable process template. The project moves from the
            Projects list to Processes (use “Show process projects” on Projects to list it there).
            You can clone it later to start a new instance and the dashboard will track metrics
            across the template and all its clones.
          </Dialog.Description>

          <div className="space-y-3">
            <Field label="Project">
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="">Pick a project…</option>
                {projects?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Cadence">
              <select
                value={cadence}
                onChange={(e) => {
                  const next = e.target.value as ProcessTemplate["cadence"];
                  setCadence(next);
                  // Only auto-snap SLA if user is on a known default
                  if (slaHours === currentCadenceDefault) {
                    const nextDefault = CADENCE_OPTIONS.find((c) => c.value === next)?.defaultSlaHours;
                    if (nextDefault) setSlaHours(nextDefault);
                  }
                }}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                {CADENCE_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Cadence note (optional)">
              <input
                type="text"
                value={cadenceFreeText}
                onChange={(e) => setCadenceFreeText(e.target.value)}
                placeholder="e.g. Every Monday morning"
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
            </Field>

            <Field label="Owner team">
              <select
                value={ownerTeamId}
                onChange={(e) => setOwnerTeamId(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="">Pick a team…</option>
                {teams?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {teams && teams.length === 0 && (
                <p className="text-[11px] text-text-muted mt-1">
                  No teams in this workspace yet. Create one in Settings → Teams.
                </p>
              )}
            </Field>

            <Field label="Responsible person">
              <select
                value={responsibleUserId}
                onChange={(e) => setResponsibleUserId(e.target.value)}
                disabled={!ownerTeam?.members?.length}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text disabled:opacity-50 focus:outline-none focus:border-accent"
              >
                {!ownerTeamId && <option value="">Pick a team first</option>}
                {ownerTeam?.members?.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {personName(m.user)}
                  </option>
                ))}
                {ownerTeamId && ownerTeam?.members?.length === 0 && (
                  <option value="">Owner team has no members</option>
                )}
              </select>
            </Field>

            <Field label="SLA (hours)">
              <input
                type="number"
                min={1}
                max={100000}
                value={slaHours}
                onChange={(e) => setSlaHours(Number(e.target.value) || 0)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              />
              <p className="text-[11px] text-text-muted mt-1">
                Expected end-to-end turnaround for one instance. {slaHours}h ≈{" "}
                {(slaHours / 24).toFixed(1)} days.
              </p>
            </Field>

            {error && (
              <div className="px-2 py-1.5 rounded border border-danger/40 bg-danger/10 text-xs text-danger">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={onClose}
                className="px-3 py-1.5 text-sm text-text-muted hover:text-text rounded"
              >
                Cancel
              </button>
              <button
                onClick={submit}
                disabled={!canSubmit}
                className="px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {create.isPending ? "Marking…" : "Mark as process"}
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium text-text-muted mb-1">{label}</label>
      {children}
    </div>
  );
}
