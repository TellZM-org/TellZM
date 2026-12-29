"use client";

import { useMemo, useState, type KeyboardEvent, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { ApiError } from "../../../../../src/lib/api-client";
import { qk } from "../../../../../src/lib/queryKeys";
import { ask } from "../../../../../src/lib/question";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { useWorkflow } from "../../../../../src/hooks/useWorkflow";
import { useLeaveGuard } from "../../../../../src/hooks/useLeaveGuard";
import {
  useDeleteWorkflow,
  useDuplicateWorkflow,
  useSaveWorkflowDefinition,
  useUpdateWorkflow,
} from "../../../../../src/hooks/useWorkflowMutation";
import { useToast } from "../../../../../src/components/ui/Toast";
import { WorkflowHeader } from "../../../../../src/components/workflows/WorkflowHeader";
import { WorkflowUsageMeter } from "../../../../../src/components/workflows/WorkflowUsageMeter";
import { ApprovalBanner } from "../../../../../src/components/workflows/approvals/ApprovalBanner";
import { WaitingAddresses } from "../../../../../src/components/workflows/approvals/WaitingAddresses";
import { WorkflowCanvas } from "../../../../../src/components/workflows/canvas/WorkflowCanvas";
import { TestPanel } from "../../../../../src/components/workflows/canvas/TestPanel";
import type { CanvasModel, Selection } from "../../../../../src/components/workflows/canvas/model";
import type { CanvasProblems } from "../../../../../src/components/workflows/canvas/serialize";
import { RuleSummaryList } from "../../../../../src/components/workflows/summary/RuleSummaryList";
import {
  conditionsNotFitting,
  currentVersionOf,
  hasRulesNeedingConversion,
  mapRefusal,
  modelOf,
  parseRefusal,
  renameRules,
  renameSelection,
  renamesOf,
  rebaseDraft,
  replaceRule,
  triggerChanges,
  withRuleActive,
  type Draft,
} from "../../../../../src/components/workflows/detail/draft";

// The workflow detail page (spec 080, T052). The saved workflow comes from React Query and the
// canvas model is derived from it on every render. Edits live in one draft, which exists only
// while there are unsaved edits; a background refetch never overwrites it.

type Tab = "canvas" | "summary";

const TABS: { id: Tab; label: string }[] = [
  { id: "canvas", label: "Canvas" },
  { id: "summary", label: "Summary" },
];

const EMPTY_MODEL: CanvasModel = { rules: [] };
const NO_PROBLEMS: CanvasProblems = {};
const SAME: <T>(value: T) => T = (value) => value;

/** The workflow moved on since the page loaded it, and that is shown until the person reloads. */
type Conflict = { currentVersion: number | null };

export default function WorkflowDetailPage(props: { params: Promise<{ workspaceSlug: string; workflowId: string }> }) {
  const params = use(props.params);
  const { workflowId } = params;
  const queryClient = useQueryClient();
  const router = useRouter();
  const companySlug = useCompanySlug();
  const { toast } = useToast();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const listPath = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/workflows`;

  const query = useWorkflow(workflowId);
  const detail = query.data;
  const duplicate = useDuplicateWorkflow(workflowId, workspaceId);
  const remove = useDeleteWorkflow(workflowId, workspaceId);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [problems, setProblems] = useState<CanvasProblems>(NO_PROBLEMS);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("canvas");
  const [testOpen, setTestOpen] = useState(false);

  const save = useSaveWorkflowDefinition(workflowId, workspaceId);
  const update = useUpdateWorkflow(workflowId, workspaceId);

  const savedModel = useMemo(() => (detail !== undefined ? modelOf(detail) : EMPTY_MODEL), [detail]);
  // The steps an admin must approve, as `ruleId:stepId`, which is how the canvas names its nodes.
  const elevatedKeys = useMemo(
    () => new Set((detail?.approval.elevatedSteps ?? []).map((step) => `${step.ruleId}:${step.stepId}`)),
    [detail],
  );
  const model = draft?.model ?? savedModel;
  const name = draft?.name ?? detail?.name ?? "";
  const description = draft?.description ?? detail?.description ?? "";
  const dirty = draft !== null;
  const canEdit = detail?.permissions.canEdit ?? false;
  const needsConversion = detail !== undefined && hasRulesNeedingConversion(detail);
  // The draft was made from an older version: someone else saved or switched the workflow since.
  const movedElsewhere = detail !== undefined && draft !== null && detail.version !== draft.baseVersion;
  const stale = conflict !== null || movedElsewhere;
  const shownVersion = conflict?.currentVersion ?? null;
  const saveBlockedReason = needsConversion
    ? "Convert the rules saved before the workflow rebuild first"
    : stale
      ? "Reload to see the latest version before saving"
      : null;

  useLeaveGuard(dirty);

  const reload = () => {
    setDraft(null);
    setConflict(null);
    setProblems(NO_PROBLEMS);
    setNotice(null);
    void queryClient.invalidateQueries({ queryKey: qk.workflow(workflowId) });
  };

  const edit = (change: Partial<Pick<Draft, "name" | "description" | "model">>) => {
    if (detail === undefined) return;
    setDraft((current) => {
      const base: Draft = current ?? {
        baseVersion: detail.version,
        name: detail.name,
        description: detail.description ?? "",
        model: savedModel,
      };
      return { ...base, ...change };
    });
    setProblems(NO_PROBLEMS);
    setNotice(null);
  };

  /** Applies the person's own switch to the draft, when the workflow moved only by that switch. */
  const rebaseOwnChange = (version: number, apply: (current: CanvasModel) => CanvasModel) => {
    setDraft((current) => (current === null ? null : rebaseDraft(current, version, apply)));
  };

  // A trigger whose type changed may leave conditions the new trigger does not offer. The person
  // is asked before the change lands; the canvas keeps the old trigger until they answer.
  const onCanvasChange = (next: CanvasModel) => {
    const changes = triggerChanges(model, next).map((change) => ({ ...change, fit: conditionsNotFitting(change.rule) }));
    const asking = changes.filter((change) => change.fit.removed > 0);
    if (asking.length === 0) {
      edit({ model: next });
      return;
    }
    void (async () => {
      let result = next;
      for (const change of asking) {
        const remove = await ask({
          title: "Remove conditions that do not fit?",
          message: `${change.fit.removed} ${change.fit.removed === 1 ? "condition" : "conditions"} on this rule ${
            change.fit.removed === 1 ? "is" : "are"
          } not offered by the new trigger.`,
          confirm: "Remove them",
          cancel: "Keep them",
        });
        if (remove) result = replaceRule(result, change.ruleId, change.fit.cleaned);
      }
      edit({ model: result });
    })();
  };

  const submit = () => {
    if (detail === undefined || draft === null || !canEdit || stale || needsConversion) return;
    const sent = draft;
    setNotice(null);
    save.mutate(
      {
        version: sent.baseVersion,
        name: sent.name,
        description: sent.description,
        projectId: detail.projectId,
        rules: sent.model.rules,
      },
      {
        onSuccess: (saved) => {
          setProblems(NO_PROBLEMS);
          // The server keeps the rules in the order sent; a rule it stored under another id is
          // renamed here, so the selection and any edits made meanwhile point at the same rule.
          const renames = renamesOf(sent.model.rules, saved.rules);
          setSelection((current) => renameSelection(current, renames));
          // Edits made while the save was in flight sit on top of what the server now holds, so
          // they stay as a draft, based on the saved version.
          setDraft((current) => {
            if (current === null || current === sent) return null;
            return { ...current, baseVersion: saved.version, model: renameRules(current.model, renames) };
          });
          setConflict(null);
        },
        onError: (error) => {
          if (!(error instanceof ApiError)) return;
          if (error.code === "WORKFLOW_VERSION_CONFLICT") {
            const currentVersion = currentVersionOf(error.details);
            setConflict({ currentVersion });
            void queryClient.invalidateQueries({ queryKey: qk.workflow(workflowId) });
            toast("error", "This workflow changed elsewhere. Reload to see the latest version.", {
              label: "Reload",
              onClick: reload,
            });
            return;
          }
          if (error.code === "WORKFLOW_NEEDS_CONVERSION") {
            setNotice(
              "Some rules were saved before the workflow rebuild. Convert them first; this save was not stored.",
            );
            return;
          }
          if (error.code === "VALIDATION_ERROR") {
            const mapped = mapRefusal(parseRefusal(error.details), sent.model);
            setProblems(mapped.problems);
            if (mapped.target !== null) setSelection(mapped.target);
            setNotice(error.message);
          }
        },
      },
    );
  };

  const onActiveChange = (active: boolean) => {
    update.mutate(
      { isActive: active },
      { onSuccess: (saved) => rebaseOwnChange(saved.version, SAME) },
    );
  };

  // A copy opens in the builder, off. The server names it "Copy of …" unless a name is sent.
  const onDuplicate = () => {
    duplicate.mutate({}, { onSuccess: (copy) => router.push(`${listPath}/${copy.id}`) });
  };

  // Deleting removes the rules for good, so the person confirms first (as the list does).
  const onDelete = async () => {
    if (detail === undefined) return;
    const yes = await ask({
      title: `Delete “${detail.name}”?`,
      message: "Its rules go with it, and any run still waiting is cancelled. This cannot be undone.",
      confirm: "Delete",
      tone: "danger",
    });
    if (!yes) return;
    remove.mutate(undefined, { onSuccess: () => router.push(listPath) });
  };

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(index + (event.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length];
    if (next === undefined) return;
    setTab(next.id);
    document.getElementById(`workflow-tab-${next.id}`)?.focus();
  };

  if (detail === undefined) {
    if (query.error === null) {
      return (
        <div role="status" aria-label="Loading workflow" className="flex h-full items-center justify-center">
          <Loader2 size={24} className="animate-spin text-text-muted" />
        </div>
      );
    }
    if (query.error instanceof ApiError && query.error.status === 404) {
      return (
        <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
          <h1 className="text-lg font-semibold text-text">Workflow not found</h1>
          <p className="text-sm text-text-muted">It may have been deleted, or you may not have access to it.</p>
          <Link href={listPath} className="text-sm text-accent hover:text-accent-hover">
            Back to workflows
          </Link>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
        <p className="text-sm text-text">This workflow could not be loaded.</p>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-text-muted hover:bg-surface-2 hover:text-text"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <WorkflowHeader
        workflowId={workflowId}
        name={name}
        description={description}
        isActive={detail.isActive}
        canEdit={canEdit}
        canDelete={detail.permissions.canDelete}
        dirty={dirty}
        saving={save.isPending}
        saveBlockedReason={saveBlockedReason}
        lastEditedBy={detail.lastEditedBy?.name ?? null}
        lastEditedAt={detail.lastEditedAt}
        duplicating={duplicate.isPending}
        onNameChange={(next) => edit({ name: next })}
        onDescriptionChange={(next) => edit({ description: next })}
        onActiveChange={onActiveChange}
        onSave={submit}
        onDuplicate={onDuplicate}
        onDelete={() => void onDelete()}
      />

      <ApprovalBanner
        approval={detail.approval}
        canApprove={detail.permissions.canApprove}
        approvalsHref={`${listPath}/approvals`}
      />
      <WaitingAddresses workflowId={detail.id} addresses={detail.waitingAddresses} />

      {stale && (
        <div role="alert" className="flex items-center justify-between gap-3 border-b border-border bg-warning/10 px-6 py-2 text-sm text-text">
          <span>
            This workflow changed elsewhere
            {shownVersion !== null ? ` (now version ${shownVersion})` : ""}. Reloading discards your unsaved edits.
          </span>
          <button type="button" onClick={reload} className="font-medium text-accent hover:text-accent-hover">
            Reload latest
          </button>
        </div>
      )}

      {needsConversion && (
        <div className="border-b border-border bg-warning/10 px-6 py-2 text-sm text-text">
          Some rules were saved before the workflow rebuild. They are listed read-only, and a save is refused until they are converted.
        </div>
      )}

      {notice !== null && (
        <div role="alert" className="border-b border-border bg-danger/10 px-6 py-2 text-sm text-text">
          {notice}
        </div>
      )}

      {!canEdit && (
        <div className="border-b border-border px-6 py-2 text-sm text-text-muted">
          You can view this workflow but not change it.
        </div>
      )}

      <div role="tablist" aria-label="Workflow views" onKeyDown={onTabKey} className="flex items-center gap-1 border-b border-border bg-surface px-6 py-2">
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              id={`workflow-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="workflow-tabpanel"
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.id)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                active ? "bg-accent/10 text-accent" : "text-text-muted hover:bg-surface-2 hover:text-text"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 px-6 pt-3">
        <WorkflowUsageMeter workspaceId={workspaceId} />
        <div className="flex items-center gap-3">
          <Link href={`${listPath}/${workflowId}/runs`} className="text-sm text-accent hover:text-accent-hover">
            Runs
          </Link>
          {/* A test runs the rule, so only a person who may edit the workflow sees it (the route asks for editor). */}
          {canEdit && (
            <button
              type="button"
              aria-expanded={testOpen}
              aria-controls="workflow-test-panel"
              onClick={() => setTestOpen((open) => !open)}
              className="rounded-md border border-border px-3 py-1 text-sm text-text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              Test
            </button>
          )}
        </div>
      </div>

      <div id="workflow-tabpanel" role="tabpanel" aria-labelledby={`workflow-tab-${tab}`} className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
        <div className="flex min-h-0 flex-1 items-stretch gap-4">
        <div className="flex min-w-0 flex-1 flex-col">
        {tab === "canvas" ? (
          <div className="flex min-h-[600px] flex-1">
            <WorkflowCanvas
              model={model}
              onChange={onCanvasChange}
              workspaceId={workspaceId}
              projectId={detail.projectId}
              readOnly={!canEdit}
              serverErrors={problems}
              selected={selection}
              onSelect={setSelection}
              elevatedKeys={elevatedKeys}
            />
          </div>
        ) : (
          <div className="space-y-3">
            {dirty && (
              <p className="text-sm text-text-muted">Unsaved edits on the canvas are not shown here until they are saved.</p>
            )}
            <RuleSummaryList
              workflowId={workflowId}
              workspaceId={workspaceId}
              rules={detail.rules}
              canEdit={canEdit}
              approval={detail.approval}
              runsBasePath={`${listPath}/${workflowId}`}
              onRuleToggled={(result) =>
                rebaseOwnChange(result.version, (current) => withRuleActive(current, result.ruleId, result.isActive))
              }
            />
          </div>
        )}
        </div>
        {testOpen && (
          <div id="workflow-test-panel" className="flex">
            <TestPanel
              workflowId={workflowId}
              workspaceId={workspaceId}
              projectId={detail.projectId}
              rules={model.rules}
              initialRuleKey={selection?.ruleKey ?? null}
              onClose={() => setTestOpen(false)}
            />
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
