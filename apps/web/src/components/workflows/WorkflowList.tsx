"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  Zap,
  Plus,
  MoreHorizontal,
  Pencil,
  Trash2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useDeleteWorkflow, useUpdateWorkflow, type WorkflowCreateInput } from "../../hooks/useWorkflowMutation";
import { useWorkflow } from "../../hooks/useWorkflow";
import { ask } from "../../lib/question";
import { NewWorkflowDialog } from "./NewWorkflowDialog";
import { RuleSummaryList } from "./summary/RuleSummaryList";

type Workflow = {
  id: string;
  name: string;
  isActive: boolean;
  rulesCount: number;
  lastRunAt: string | null;
  runCount: number;
};

type WorkflowListProps = {
  workflows?: Workflow[];
  workspaceId: string;
  /** The detail page's path for a workflow id; its rules summary links to the runs under it. */
  workflowPath: (workflowId: string) => string;
  onEdit?: (id: string) => void;
  onCreate?: (data: WorkflowCreateInput) => void;
  /** A create is being sent; the dialog's button waits for it. */
  creating?: boolean;
  /**
   * Whether the person may manage workflows (the `manage_workflows` capability). Without it the
   * list is view-only: no New Workflow button, the Active switch shows its state and cannot be
   * changed, and there is no Edit or Delete menu. The server still refuses each write (SC-009).
   * Defaults to false, so a caller that does not say gets the view-only list.
   */
  canEdit?: boolean;
};

export function WorkflowList({
  workflows = [],
  workspaceId,
  workflowPath,
  onEdit,
  onCreate,
  creating = false,
  canEdit = false,
}: WorkflowListProps) {
  const [modalOpen, setModalOpen] = useState(false);

  const handleCreate = (data: WorkflowCreateInput) => {
    onCreate?.(data);
    setModalOpen(false);
  };

  if (workflows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <div className="w-12 h-12 rounded-full bg-surface-2 flex items-center justify-center mb-4">
          <Zap size={24} className="text-text-muted" />
        </div>
        <h3 className="text-sm font-medium text-text mb-1">No workflows yet</h3>
        <p className="text-sm text-text-muted mb-4 max-w-sm">
          {canEdit
            ? "Automate repetitive tasks by creating workflow rules with triggers, conditions, and actions."
            : "Workflows that automate repetitive tasks will appear here."}
        </p>
        {canEdit && (
          <button
            onClick={() => setModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
          >
            <Plus size={16} />
            New Workflow
          </button>
        )}
        {canEdit && (
          <NewWorkflowDialog open={modalOpen} onOpenChange={setModalOpen} workspaceId={workspaceId} onCreate={handleCreate} submitting={creating} />
        )}
      </div>
    );
  }

  return (
    <div>
      {canEdit && (
        <div className="flex justify-end mb-4">
          <button
            onClick={() => setModalOpen(true)}
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
          >
            <Plus size={16} />
            New Workflow
          </button>
        </div>
      )}

      <div className="border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-text-muted text-left">
              <th className="px-4 py-3 font-medium">Name</th>
              <th className="px-4 py-3 font-medium w-20">Active</th>
              <th className="px-4 py-3 font-medium w-20">Rules</th>
              <th className="px-4 py-3 font-medium w-36">Last Run</th>
              <th className="px-4 py-3 font-medium w-24">Runs</th>
              <th className="px-4 py-3 font-medium w-16" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {workflows.map((wf) => (
              <WorkflowRow
                key={wf.id}
                workflow={wf}
                workspaceId={workspaceId}
                workflowPath={workflowPath}
                canEdit={canEdit}
                onEdit={() => onEdit?.(wf.id)}
              />
            ))}
          </tbody>
        </table>
      </div>

      {canEdit && (
        <NewWorkflowDialog open={modalOpen} onOpenChange={setModalOpen} workspaceId={workspaceId} onCreate={handleCreate} submitting={creating} />
      )}
    </div>
  );
}

function WorkflowRow({
  workflow,
  workspaceId,
  workflowPath,
  canEdit,
  onEdit,
}: {
  workflow: Workflow;
  workspaceId: string;
  workflowPath: (workflowId: string) => string;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const deleteMutation = useDeleteWorkflow(workflow.id, workspaceId);
  const updateMutation = useUpdateWorkflow(workflow.id, workspaceId);
  const [rulesOpen, setRulesOpen] = useState(false);

  // Deleting a workflow removes its rules for good, so the person confirms first.
  const confirmDelete = async () => {
    const yes = await ask({
      title: `Delete “${workflow.name}”?`,
      message: "Its rules go with it, and any run still waiting is cancelled. This cannot be undone.",
      confirm: "Delete",
      tone: "danger",
    });
    if (yes) deleteMutation.mutate();
  };

  // The same track and knob for the switch whether it can be changed or only shown.
  const track = `relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
    workflow.isActive ? "bg-accent" : "bg-surface-2"
  }`;
  const knob = `inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
    workflow.isActive ? "translate-x-4" : "translate-x-1"
  }`;

  return (
    <>
    <tr className="hover:bg-surface-2/50 transition-colors">
      <td className="px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setRulesOpen((open) => !open)}
            aria-expanded={rulesOpen}
            aria-label={`${rulesOpen ? "Hide" : "Show"} the rules of ${workflow.name}`}
            className="rounded p-0.5 text-text-muted hover:bg-surface-2 hover:text-text transition-colors"
          >
            {rulesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          <button
            onClick={onEdit}
            className="text-text hover:text-accent font-medium transition-colors"
          >
            {workflow.name}
          </button>
        </div>
      </td>
      <td className="px-4 py-3">
        {canEdit ? (
          <button
            onClick={() => updateMutation.mutate({ isActive: !workflow.isActive })}
            className={track}
            role="switch"
            aria-checked={workflow.isActive}
          >
            <span className={knob} />
          </button>
        ) : (
          <span
            role="switch"
            aria-checked={workflow.isActive}
            aria-disabled="true"
            aria-label={`Active: ${workflow.isActive ? "on" : "off"}`}
            title="Only people with the manage workflows permission can turn a workflow on or off."
            className={`${track} opacity-60`}
          >
            <span className={knob} />
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-text-muted">{workflow.rulesCount}</td>
      <td className="px-4 py-3 text-text-muted">
        {workflow.lastRunAt
          ? formatDistanceToNow(new Date(workflow.lastRunAt), { addSuffix: true })
          : "Never"}
      </td>
      <td className="px-4 py-3 text-text-muted">{workflow.runCount}</td>
      <td className="px-4 py-3">
        {canEdit && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text transition-colors">
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="min-w-[140px] bg-surface border border-border rounded-lg shadow-lg py-1 z-50"
                align="end"
                sideOffset={4}
              >
                <DropdownMenu.Item
                  className="flex items-center gap-2 px-3 py-2 text-sm text-text hover:bg-surface-2 cursor-pointer outline-none"
                  onSelect={onEdit}
                >
                  <Pencil size={14} />
                  Edit
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="flex items-center gap-2 px-3 py-2 text-sm text-danger hover:bg-surface-2 cursor-pointer outline-none"
                  onSelect={() => void confirmDelete()}
                >
                  <Trash2 size={14} />
                  Delete
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </td>
    </tr>
    {rulesOpen && (
      <tr className="bg-surface/40">
        <td colSpan={6} className="px-4 py-3">
          <WorkflowRulesSummary
            workflowId={workflow.id}
            workspaceId={workspaceId}
            runsBasePath={workflowPath(workflow.id)}
          />
        </td>
      </tr>
    )}
    </>
  );
}

/** The rules of one workflow, loaded when its row is opened (the list does not carry them). */
function WorkflowRulesSummary({
  workflowId,
  workspaceId,
  runsBasePath,
}: {
  workflowId: string;
  workspaceId: string;
  runsBasePath: string;
}) {
  const query = useWorkflow(workflowId);
  if (query.data === undefined) {
    return query.error !== null ? (
      <p className="text-sm text-text-muted">The rules could not be loaded.</p>
    ) : (
      <p className="text-sm text-text-muted">Loading the rules…</p>
    );
  }
  return (
    <RuleSummaryList
      workflowId={workflowId}
      workspaceId={workspaceId}
      rules={query.data.rules}
      canEdit={query.data.permissions.canEdit}
      approval={query.data.approval}
      runsBasePath={runsBasePath}
    />
  );
}
