"use client";

/**
 * A4 print view of a process instance.
 *
 * One section per stage, dispatching on nodeType:
 *   - form         → label/value pairs from the stage's form fields
 *   - project_step → name + task list of the spawned project (project_step
 *                    nodes have no form; the engine spawns a Project, and
 *                    the printed sheet should show its tasks so reviewers
 *                    can see what was done at this stage).
 *   - checklist    → name + item list of the spawned checklist run.
 */

import { useEffect } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Printer, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { personName } from "../../../../../../../src/lib/person-name";
import { useFormProcessInstance } from "../../../../../../../src/hooks/useFormProcess";
import { useForms } from "../../../../../../../src/hooks/useForms";
import { useWorkspaceBySlug } from "../../../../../../../src/hooks/useWorkspace";
import { resolveWidth } from "../../../../../../../src/lib/form-width";
import { api } from "../../../../../../../src/lib/api-client";

type ChecklistItem = { label: string; mandatory?: boolean; owner?: string; width?: "full" | "1/2" | "1/3" | "1/4" };
type FieldDef = {
  key: string;
  label?: string;
  labelAr?: string | null;
  type?: string;
  hidden?: boolean;
  width?: "full" | "1/2" | "1/3" | "1/4";
  columnSpan?: number;
  formulaConfig?: { prefix?: string; suffix?: string; decimals?: number };
  checklistConfig?: { items?: ChecklistItem[] };
  stepsConfig?: { defaultCount?: number; perRow?: number; itemPlaceholder?: string };
};

type NodeDef = {
  ref: string;
  label: string;
  labelAr?: string | null;
  formId: string;
  nodeType?: "form" | "project_step" | "checklist";
  processTemplateId?: string | null;
  processChecklistId?: string | null;
};
type NodeState = {
  ref: string;
  status: string;
  submissions?: Array<{ submissionId: string }>;
  workingValues?: Record<string, unknown>;
  spawnedProjectId?: string | null;
  /** There is a project, and the person cannot open it: its id is left out (spec 086). */
  projectClosed?: true;
  spawnedChecklistRunId?: string | null;
};
type CompletedEntry = { nodeRef: string; submissionId: string };
type Submission = { id?: string; submissionId?: string; values: Record<string, unknown> };

type Instance = {
  id: string;
  templateName: string;
  status: string;
  triggeredBy?: { id: string; name: string; email: string } | null;
  triggeredAt?: string;
  masterRecordValues?: Record<string, unknown>;
  masterRecordName?: string | null;
  nodes: NodeDef[];
  nodeStates: NodeState[];
  completedNodes?: CompletedEntry[];
  submissionsById?: Record<string, Submission>;
};

export default function InstanceFormsPrintPage() {
  const params = useParams<{ workspaceSlug: string; instanceId: string }>();
  const searchParams = useSearchParams();
  const autoprint = searchParams?.get("autoprint") === "1";

  const { data: ws } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data: instance, isLoading } = useFormProcessInstance(params?.instanceId);
  const inst = instance as Instance | undefined;
  const { data: formsRaw } = useForms(ws?.id);
  const forms = (formsRaw as Array<{ id: string; fields?: FieldDef[] }> | undefined) ?? [];
  const formsById = new Map(forms.map((f) => [f.id, f]));

  useEffect(() => {
    if (!autoprint || !inst || isLoading) return;
    const t = setTimeout(() => window.print(), 350);
    return () => clearTimeout(t);
  }, [autoprint, inst, isLoading]);

  if (isLoading || !inst) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-black">
        <Loader2 className="animate-spin" />
      </div>
    );
  }

  return (
    <div className="bg-white text-black min-h-screen">
      {/* Print-suppressed top bar */}
      <div className="no-print flex items-center gap-3 px-6 py-2 border-b border-border bg-surface text-text">
        <Link
          href={`/${params?.workspaceSlug}/processes/instances/${params?.instanceId}/process`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> Back to process
        </Link>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 px-3 py-1 text-xs border border-border rounded hover:bg-surface-2"
        >
          <Printer size={12} /> Print / Save as PDF
        </button>
      </div>

      <article className="a4-page mx-auto bg-white text-black">
        <header className="mb-5 pb-3 border-b border-black/20">
          <div className="text-[10px] uppercase tracking-wider text-black/60">
            {inst.templateName}
          </div>
          <h1 className="text-[18px] font-semibold mt-0.5">
            {inst.masterRecordName || inst.templateName}
          </h1>
          <div className="text-[11px] text-black/70 mt-1">
            Status: <strong>{inst.status}</strong>
            {inst.triggeredBy && <> · Triggered by {personName(inst.triggeredBy)}</>}
            {inst.triggeredAt && <> · {new Date(inst.triggeredAt).toLocaleDateString()}</>}
          </div>
        </header>

        <div className="space-y-4">
          {inst.nodes.map((node) => {
            const ns = inst.nodeStates.find((s) => s.ref === node.ref);
            return (
              <section key={node.ref}>
                <h2 className="text-[13px] font-semibold border-b border-black/20 pb-1 mb-2">
                  {node.label}
                </h2>
                {node.nodeType === "project_step" ? (
                  <SpawnedProjectPrint spawnedProjectId={ns?.spawnedProjectId ?? null} isClosed={ns?.projectClosed === true} />
                ) : node.nodeType === "checklist" ? (
                  <SpawnedChecklistPrint runId={ns?.spawnedChecklistRunId ?? null} />
                ) : (
                  <FormFieldsPrint
                    node={node}
                    nodeState={ns}
                    instance={inst}
                    formsById={formsById}
                  />
                )}
              </section>
            );
          })}
        </div>

        <footer className="mt-6 pt-2 border-t border-black/20 text-[9px] text-black/50">
          {inst.id}
        </footer>
      </article>

      <style jsx global>{`
        /* Screen preview — looks like a single A4 sheet but content can grow. */
        .a4-page {
          width: 210mm;
          padding: 14mm 16mm;
          box-sizing: border-box;
        }

        @media print {
          .no-print { display: none !important; }

          /* The (app) layout pins content inside h-screen + overflow:auto
             scroll containers, which makes the browser print only the
             visible viewport. Neutralize every ancestor in print so
             content flows freely across pages. */
          @page { size: A4; margin: 14mm 16mm; }
          html, body {
            background: white !important;
            margin: 0 !important;
            padding: 0 !important;
            height: auto !important;
            overflow: visible !important;
          }
          html, body, body * {
            overflow: visible !important;
            max-height: none !important;
            height: auto !important;
          }
          .a4-page {
            width: auto !important;
            padding: 0 !important;
            margin: 0 !important;
          }
          /* Avoid splitting a section header from its first row. */
          section { break-inside: auto; }
          section > h2 { break-after: avoid; }
        }
      `}</style>
    </div>
  );
}

// Form-fields layout for a stage whose nodeType is "form" (or undefined).
// Prints every visible field — even those without a submitted value — so the
// printed sheet mirrors the form's layout, not just the captured data.
function FormFieldsPrint({
  node,
  nodeState,
  instance,
  formsById,
}: {
  node: NodeDef;
  nodeState: NodeState | undefined;
  instance: Instance;
  formsById: Map<string, { id: string; fields?: FieldDef[] }>;
}) {
  const form = formsById.get(node.formId);
  const fields = (form?.fields ?? []).filter((f) => !f.hidden && f.type !== "table_group");
  const values = collectValuesForNode(instance, node.ref, nodeState);
  if (fields.length === 0) {
    return <p className="text-[11px] italic text-black/50 ml-2">— No fields defined —</p>;
  }
  return (
    <div className="grid grid-cols-12 gap-x-4 gap-y-2 text-[11px]">
      {fields.map((f) => {
        const w = resolveWidth(f);
        const colClass = printColClass(w);
        const v = values[f.key];
        const inline = isInlineField(f);
        const valueEl = isPresent(v) ? formatVal(v, f) : <span className="text-black/35">—</span>;
        const isChecklist = f.type === "checklist";
        const isSteps = f.type === "steps";
        return (
          <div key={f.key} className={`${colClass} break-inside-avoid`}>
            {isChecklist ? (
              <ChecklistPrint field={f} value={v as Record<string, boolean> | undefined} />
            ) : isSteps ? (
              <StepsPrint field={f} value={v as string[] | undefined} />
            ) : inline ? (
              <div className="flex items-baseline gap-2 border-b border-black/15 pb-0.5 min-h-[14px]">
                <span className="text-[9px] uppercase tracking-wider text-black/55 shrink-0">
                  {f.label ?? f.key}:
                </span>
                <span className="text-black break-words">{valueEl}</span>
              </div>
            ) : (
              <>
                <div className="text-[9px] uppercase tracking-wider text-black/55">
                  {f.label ?? f.key}
                </div>
                <div className="text-black break-words mt-0.5 border-b border-black/15 pb-0.5 min-h-[14px]">
                  {valueEl}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// project_step nodes don't have a form — they spawn a Project. The print
// sheet shows the project name + its task list with statuses so reviewers
// can see what got done at this stage.
function SpawnedProjectPrint({ spawnedProjectId, isClosed }: { spawnedProjectId: string | null; isClosed: boolean }) {
  const { data: project } = useQuery({
    queryKey: ["print-spawned-project-detail", spawnedProjectId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        name: string;
        slug: string;
        description: string | null;
        status: string;
      }>(`/projects/${spawnedProjectId}`),
    enabled: !!spawnedProjectId,
  });
  const { data: tasks } = useQuery({
    queryKey: ["print-spawned-project-tasks", spawnedProjectId ?? ""],
    queryFn: () =>
      api.get<Array<{
        id: string;
        title: string;
        status: string;
        priority: string;
        assigneeId: string | null;
        dueDate: string | null;
      }>>(`/projects/${spawnedProjectId}/tasks`),
    enabled: !!spawnedProjectId,
  });

  if (!spawnedProjectId) {
    return (
      <p className="text-[11px] italic text-black/50 ml-2">
        {isClosed ? "— In a project you cannot open —" : "— Project not yet spawned for this stage —"}
      </p>
    );
  }

  const TERMINAL = new Set(["done", "completed", "cancelled"]);
  const total = tasks?.length ?? 0;
  const done = (tasks ?? []).filter((t) => TERMINAL.has((t.status ?? "").toLowerCase())).length;

  return (
    <div className="text-[11px] space-y-2">
      <div className="flex items-baseline gap-2">
        <span className="text-[9px] uppercase tracking-wider text-black/55">Project:</span>
        <span className="text-black font-medium break-words">{project?.name ?? "…"}</span>
        <span className="text-black/55">·</span>
        <span className="text-black/70 tabular-nums">{done} / {total} tasks done</span>
        {project?.status && (
          <>
            <span className="text-black/55">·</span>
            <span className="text-black/70">{project.status}</span>
          </>
        )}
      </div>
      {project?.description && (
        <p className="text-[10px] text-black/70 italic">{project.description}</p>
      )}
      {!tasks ? (
        <p className="text-[10px] italic text-black/40">Loading tasks…</p>
      ) : tasks.length === 0 ? (
        <p className="text-[10px] italic text-black/40">— No tasks defined —</p>
      ) : (
        <ol className="ml-2 space-y-0.5 list-decimal list-inside">
          {tasks.map((t) => {
            const isDone = TERMINAL.has((t.status ?? "").toLowerCase());
            return (
              <li key={t.id} className="text-black break-inside-avoid">
                <span className="font-mono text-[12px] mr-1">{isDone ? "☑" : "☐"}</span>
                <span className={isDone ? "line-through text-black/55" : ""}>{t.title}</span>
                <span className="text-[9px] text-black/55 ml-1">[{t.status}]</span>
                {t.dueDate && (
                  <span className="text-[9px] text-black/55 ml-1">
                    · due {new Date(t.dueDate).toLocaleDateString()}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// checklist nodes spawn a checklist run. The print sheet shows the items +
// their statuses + assignees so reviewers can sign off.
function SpawnedChecklistPrint({ runId }: { runId: string | null }) {
  const { data: run } = useQuery({
    queryKey: ["print-spawned-checklist-run", runId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        status: string;
        startedAt: string;
        completedAt: string | null;
        template: { id: string; name: string };
        items: Array<{
          id: string;
          itemId: string;
          status: string;
          dueAt: string | null;
          assigneeId: string | null;
          item: { title: string; parentId: string | null };
          assignee: { id: string; name: string | null; email: string } | null;
        }>;
      }>(`/process-checklist-runs/${runId}`),
    enabled: !!runId,
  });

  if (!runId) {
    return (
      <p className="text-[11px] italic text-black/50 ml-2">
        — Checklist not yet spawned for this stage —
      </p>
    );
  }
  if (!run) {
    return <p className="text-[11px] italic text-black/40 ml-2">Loading checklist…</p>;
  }

  const TERMINAL = new Set(["completed", "skipped"]);
  const total = run.items.length;
  const done = run.items.filter((i) => TERMINAL.has(i.status)).length;

  return (
    <div className="text-[11px] space-y-2">
      <div className="flex items-baseline gap-2">
        <span className="text-[9px] uppercase tracking-wider text-black/55">Checklist:</span>
        <span className="text-black font-medium break-words">{run.template.name}</span>
        <span className="text-black/55">·</span>
        <span className="text-black/70 tabular-nums">{done} / {total} items done</span>
        <span className="text-black/55">·</span>
        <span className="text-black/70">{run.status}</span>
      </div>
      {run.items.length === 0 ? (
        <p className="text-[10px] italic text-black/40">— No items defined —</p>
      ) : (
        <ul className="ml-2 space-y-0.5">
          {run.items.map((ri) => {
            const isDone = TERMINAL.has(ri.status);
            return (
              <li key={ri.id} className="text-black break-inside-avoid">
                <span className="font-mono text-[12px] mr-1">{isDone ? "☑" : "☐"}</span>
                <span className={isDone ? "line-through text-black/55" : ""}>{ri.item.title}</span>
                <span className="text-[9px] text-black/55 ml-1">[{ri.status}]</span>
                {ri.assignee && (
                  <span className="text-[9px] text-black/55 ml-1">
                    · {personName(ri.assignee)}
                  </span>
                )}
                {ri.dueAt && (
                  <span className="text-[9px] text-black/55 ml-1">
                    · due {new Date(ri.dueAt).toLocaleDateString()}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function StepsPrint({ field, value }: { field: FieldDef; value?: string[] }) {
  const cfg = field.stepsConfig ?? {};
  const defaultCount = Math.max(1, cfg.defaultCount ?? 3);
  const perRow = Math.max(1, Math.min(6, cfg.perRow ?? 3));
  const items = (value ?? []).map((s) => String(s ?? "").trim());
  // When nothing has been entered yet, fill blank rows up to defaultCount so
  // the printed sheet shows where to write.
  const display = items.length === 0 ? new Array(defaultCount).fill("") : items;
  const colClass = printColClass(perRowToWidth(perRow));
  return (
    <div>
      <div className="text-[9px] uppercase tracking-wider text-black/55 mb-1">
        {field.label ?? field.key}
      </div>
      <ol className="grid grid-cols-12 gap-x-3 gap-y-1 text-[11px]">
        {display.map((s, i) => (
          <li key={i} className={`${colClass} flex items-baseline gap-1.5`}>
            <span className="text-black/55 shrink-0">{i + 1}.</span>
            <span className="flex-1 text-black break-words border-b border-black/15 pb-0.5 min-h-[14px]">
              {s || <span className="text-black/35">—</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function perRowToWidth(perRow: number): "full" | "1/2" | "1/3" | "1/4" {
  if (perRow <= 1) return "full";
  if (perRow === 2) return "1/2";
  if (perRow === 3) return "1/3";
  return "1/4";
}

function ChecklistPrint({ field, value }: { field: FieldDef; value?: Record<string, boolean> }) {
  const items = field.checklistConfig?.items ?? [];
  const checked = value ?? {};
  return (
    <div>
      <div className="text-[9px] uppercase tracking-wider text-black/55 mb-1">
        {field.label ?? field.key}
      </div>
      {items.length === 0 ? (
        <p className="text-[10px] italic text-black/40">— No items defined —</p>
      ) : (
        <ul className="grid grid-cols-12 gap-x-3 gap-y-0.5">
          {items.map((item, i) => {
            const isOn = !!checked[item.label];
            const colClass = printColClass(item.width ?? "full");
            return (
              <li key={i} className={`${colClass} flex items-baseline gap-1.5 text-[11px]`}>
                <span className="font-mono text-[12px] leading-none">{isOn ? "☑" : "☐"}</span>
                <span className="text-black break-words flex-1">{item.label}</span>
                {item.mandatory && <span className="text-[8px] text-black/40">(required)</span>}
                {item.owner && <span className="text-[8px] text-black/55">{item.owner}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// Single-line value field types print as "Label: value" on one row;
// multi-line / list-style types keep label-above-value layout.
function isInlineField(f: { type?: string }): boolean {
  switch (f.type) {
    case "textarea":
    case "checklist":
    case "approval":
    case "multi_select":
    case "steps":
      return false;
    default:
      return true;
  }
}

function printColClass(w: "full" | "1/2" | "1/3" | "1/4"): string {
  // For print we keep the same proportions even on narrow widths — no
  // mobile breakpoint collapsing, since A4 is always wide enough.
  switch (w) {
    case "full": return "col-span-12";
    case "1/2":  return "col-span-6";
    case "1/3":  return "col-span-4";
    case "1/4":  return "col-span-3";
  }
}

function collectValuesForNode(
  inst: Instance,
  nodeRef: string,
  ns: NodeState | undefined,
): Record<string, unknown> {
  const fromWV = ns?.workingValues ?? {};
  if (Object.keys(fromWV).length > 0) return fromWV;
  // For the trigger node, values live on the master record.
  const completed = (inst.completedNodes ?? []).find((c) => c.nodeRef === nodeRef);
  if (completed?.submissionId === "trigger") {
    return inst.masterRecordValues ?? {};
  }
  if (completed?.submissionId) {
    const sub = inst.submissionsById?.[completed.submissionId];
    if (sub) return sub.values ?? {};
  }
  return {};
}

function isPresent(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v) && v.length === 0) return false;
  if (typeof v === "object" && !Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0) return false;
  return true;
}

function formatVal(v: unknown, f: FieldDef): string {
  if (v === undefined || v === null || v === "") return "—";
  if (f.type === "steps" && Array.isArray(v)) {
    const items = v.map((s) => String(s ?? "").trim()).filter((s) => s);
    return items.length === 0 ? "—" : items.map((s, i) => `${i + 1}. ${s}`).join("\n");
  }
  if (f.type === "attachment" && Array.isArray(v)) {
    const names = v.map((it) => (it && typeof it === "object" && "fileName" in it ? String((it as { fileName: unknown }).fileName) : "")).filter((s) => s);
    return names.length === 0 ? "—" : `📎 ${names.join(" · ")}`;
  }
  if (Array.isArray(v)) return v.length === 0 ? "—" : v.map(String).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  if (f.type === "formula" && typeof v === "number") {
    const decimals = f.formulaConfig?.decimals ?? 2;
    const prefix = f.formulaConfig?.prefix ?? "";
    const suffix = f.formulaConfig?.suffix ?? "";
    return `${prefix}${v.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${suffix}`;
  }
  if (f.type === "date" && typeof v === "string") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString();
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}
