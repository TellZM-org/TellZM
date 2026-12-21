"use client";

/**
 * InstanceDocument — canonical A4-style HTML rendering of a form-process
 * instance (PR-O Phase A).
 *
 * Render order matches the spec:
 *   1. Title block (template name, master name, status, triggered metadata)
 *   2. Master record summary (every populated value on the BaseRecord)
 *   3. Stage sections (one per submission, chronologically)
 *   4. Skipped stages (one-line italic notes)
 *   5. Comments (rendered from the instance's FormProcessComment list)
 *   6. Footer (generation timestamp + workspace tag)
 *
 * The layout intentionally does NOT use Radix or any modal primitive — it's
 * a static document so the same DOM is what Phase B's Playwright pipeline
 * will render to PDF without any client-side runtime.
 */

import { format } from "date-fns";
import {
  orderedStageEntries,
  findSkippedStages,
  timeBetween,
  type DocFieldDef,
  type DocNodeDef,
  type DocNodeState,
  type DocCompletedNode,
  type DocTransition,
  type DocSubmission,
  type DocForm,
} from "./instance-document-utils";
import { safeLinkHref } from "../../../lib/public-page";
import { richTextToHtml } from "../../../lib/rich-text";
import "./instance-document.css";

// ─── Public props ───────────────────────────────────────────

export type InstanceDocumentProps = {
  instance: {
    id: string;
    templateName: string;
    masterRecordValues: Record<string, unknown>;
    masterRecordName?: string | null;
    masterFields: Array<{ id: string; key: string | null; name: string; type: string; config?: unknown }>;
    nodes: DocNodeDef[];
    nodeStates: DocNodeState[];
    completedNodes: DocCompletedNode[];
    transitionLog: DocTransition[];
    formsById: Record<string, DocForm>;
    submissionsById: Record<string, DocSubmission>;
    comments: Array<{
      id: string;
      nodeRef?: string | null;
      authorName: string;
      content: unknown;
      createdAt: string;
    }>;
    triggeredBy: { id: string; name: string };
    triggeredAt: string;
    slaDeadline: string | null;
    completedAt?: string | null;
    cancelledAt?: string | null;
    status: string;
    workspaceSlug: string;
    workspaceName: string;
  };
  /** When false (default) only the latest revision per node is rendered.
   *  When true, every revision is included chronologically — used by the
   *  "Show all revisions" toolbar toggle. */
  includeAllRevisions?: boolean;
};

// ─── Component ──────────────────────────────────────────────

export function InstanceDocument({ instance, includeAllRevisions = false }: InstanceDocumentProps) {
  const masterName = instance.masterRecordName?.trim() || `Instance ${instance.id.slice(-8)}`;

  const stageEntries = orderedStageEntries({
    nodes: instance.nodes,
    nodeStates: instance.nodeStates,
    completedNodes: instance.completedNodes,
    submissionsById: instance.submissionsById,
    formsById: instance.formsById,
    includeAllRevisions,
  });

  const skippedStages = findSkippedStages({
    nodes: instance.nodes,
    nodeStates: instance.nodeStates,
    transitionLog: instance.transitionLog,
  });

  // Build a quick lookup table for master field labelling. Master record
  // values are typically keyed by BaseField id, but trigger form keys may
  // also leak in (engine spreads triggerValues into masterRecord.values at
  // creation). Anything we can't resolve is silently skipped — those values
  // surface in the trigger node's stage section instead.
  const populatedMasterFields = instance.masterFields.filter((f) => {
    const v = instance.masterRecordValues[f.id];
    return v !== undefined && v !== null && v !== "";
  });

  const generatedAt = new Date();

  return (
    <article className="instance-document">
      <header className="doc-page-header" aria-hidden>
        <div className="doc-header-left">
          <span className="doc-workspace">{instance.workspaceName}</span>
          <span className="doc-logo">TellZM</span>
        </div>
        <div className="doc-header-right">
          <div>
            {masterName} <span className="doc-id-tag">#{instance.id.slice(-8)}</span>
          </div>
        </div>
      </header>

      <section className="doc-title-block">
        <h1>{instance.templateName}</h1>
        <h2>{masterName}</h2>
        <div className="doc-meta-row">
          <span className="doc-instance-id">{instance.id}</span>
          <span className={`doc-status doc-status-${instance.status}`}>
            {instance.status.replace(/_/g, " ")}
          </span>
        </div>
        <div className="doc-meta-row doc-meta-row-soft">
          <span>Triggered by {instance.triggeredBy.name}</span>
          <span>{safeFormat(instance.triggeredAt, "PPp")}</span>
          {instance.completedAt && (
            <span>Completed in {timeBetween(instance.triggeredAt, instance.completedAt)}</span>
          )}
          {instance.cancelledAt && !instance.completedAt && (
            <span>Cancelled {safeFormat(instance.cancelledAt, "PPp")}</span>
          )}
          {instance.slaDeadline && !instance.completedAt && !instance.cancelledAt && (
            <span>SLA due {safeFormat(instance.slaDeadline, "PP")}</span>
          )}
        </div>
      </section>

      <section className="doc-master-summary">
        <h3>Master record</h3>
        {populatedMasterFields.length === 0 ? (
          <p className="doc-empty">
            <em>No master record values to display.</em>
          </p>
        ) : (
          <dl className="doc-kv-grid">
            {populatedMasterFields.map((f) => (
              <div key={f.id} className="doc-kv-row">
                <dt>{f.name}</dt>
                <dd>{renderFieldValue(f.type, instance.masterRecordValues[f.id], { fieldConfig: f.config })}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {stageEntries.map((entry) => (
        <section
          key={`${entry.ref}-${entry.revisionNumber}-${entry.submissionId}`}
          className="doc-stage-section"
        >
          <header className="doc-stage-header">
            <h3>
              Stage {entry.stageNumber} — {entry.label}
            </h3>
            <div className="doc-stage-meta">
              Submitted by {entry.submitterName}
              {" · "}
              {safeFormat(entry.completedAt, "d MMM yyyy HH:mm")}
              {entry.revisionNumber > 1 && (
                <span className="doc-rev-tag">rev {entry.revisionNumber}</span>
              )}
            </div>
          </header>
          <div className="doc-stage-body">
            {entry.fields.length === 0 ? (
              <p className="doc-empty">
                <em>Form schema unavailable; raw values below.</em>
              </p>
            ) : (
              <dl className="doc-kv-grid">
                {entry.fields.map((field) => (
                  <FieldRow key={field.key} field={field} value={entry.values[field.key]} />
                ))}
              </dl>
            )}
          </div>
        </section>
      ))}

      {skippedStages.length > 0 && (
        <section className="doc-skipped-block">
          {skippedStages.map((s) => (
            <p key={s.ref} className="doc-stage-skipped">
              <em>
                Stage {s.stageNumber} — {s.label}: skipped because {s.skipReason}
              </em>
            </p>
          ))}
        </section>
      )}

      <section className="doc-comments">
        <h3>Comments</h3>
        {instance.comments.length === 0 ? (
          <p className="doc-comments-empty">
            <em>No comments on this instance.</em>
          </p>
        ) : (
          <ul className="doc-comment-list">
            {instance.comments.map((c) => (
              <li key={c.id} className="doc-comment">
                <div className="doc-comment-meta">
                  <strong>{c.authorName}</strong>
                  {c.nodeRef && (
                    <span className="doc-comment-ref">
                      {nodeLabelByRef(instance.nodes, c.nodeRef)}
                    </span>
                  )}
                  <span className="doc-comment-date">{safeFormat(c.createdAt, "PPp")}</span>
                </div>
                <div className="doc-comment-body">{renderCommentContent(c.content)}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="doc-page-footer">
        <span>Generated {format(generatedAt, "PPp")}</span>
        <span>TellZM — {instance.workspaceSlug}</span>
      </footer>
    </article>
  );
}

// ─── Field row ─────────────────────────────────────────────

function FieldRow({ field, value }: { field: DocFieldDef; value: unknown }) {
  if (field.type === "table_group") {
    return <TableGroupRow field={field} value={value} />;
  }
  return (
    <div className="doc-kv-row">
      <dt>{field.label}</dt>
      <dd>{renderFieldValue(field.type, value, { fieldConfig: field })}</dd>
    </div>
  );
}

function TableGroupRow({ field, value }: { field: DocFieldDef; value: unknown }) {
  const subFields = field.tableGroupConfig?.subFields ?? [];
  const rows = Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];

  if (subFields.length === 0) {
    // Defensive: render the raw values list when the config is incomplete.
    return (
      <div className="doc-kv-row doc-kv-row-wide">
        <dt>{field.label}</dt>
        <dd>
          <p className="doc-empty">
            <em>(no sub-field schema configured)</em>
          </p>
        </dd>
      </div>
    );
  }

  return (
    <div className="doc-kv-row doc-kv-row-wide">
      <dt>{field.label}</dt>
      <dd>
        {rows.length === 0 ? (
          <p className="doc-empty">
            <em>(no rows)</em>
          </p>
        ) : (
          <table className="doc-table-group">
            <thead>
              <tr>
                {subFields.map((sf) => (
                  <th key={sf.key}>{sf.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {subFields.map((sf) => (
                    <td key={sf.key}>{renderFieldValue(sf.type, row[sf.key], { fieldConfig: sf })}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </dd>
    </div>
  );
}

// ─── Value renderers ───────────────────────────────────────

type RenderCtx = { fieldConfig?: unknown };

function renderFieldValue(type: string, value: unknown, ctx: RenderCtx = {}): React.ReactNode {
  if (value === null || value === undefined || value === "") {
    return <span className="doc-value-empty">—</span>;
  }

  switch (type) {
    case "email":
      return (
        <a className="doc-value-link" href={`mailto:${String(value)}`}>
          {String(value)}
        </a>
      );
    case "url": {
      const href = safeLinkHref(value);
      if (!href) return <span>{String(value)}</span>;
      return (
        <a className="doc-value-link" href={href} target="_blank" rel="noreferrer">
          {String(value)}
        </a>
      );
    }
    case "phone":
      return (
        <a className="doc-value-link" href={`tel:${String(value)}`}>
          {String(value)}
        </a>
      );
    case "textarea":
      return <span className="doc-longtext">{String(value)}</span>;
    case "rich_text":
    case "richtext":
      return renderRichText(value);
    case "date":
      return <span>{safeFormat(String(value), "d MMM yyyy")}</span>;
    case "number":
      return <span>{String(value)}</span>;
    case "checkbox":
      return <span className="doc-checkbox">{toBool(value) ? "✓" : "✗"}</span>;
    case "select":
    case "single-select":
    case "single_select":
      return <span>{resolveSingleOption(value, ctx)}</span>;
    case "multi-select":
    case "multi_select":
      return <span>{resolveMultiOption(value, ctx)}</span>;
    case "relation":
    case "link":
      // TODO: relation resolution is out of scope for PR-O Phase A. The
      // submission JSON carries opaque IDs; resolving them to display labels
      // requires a per-relation lookup against the linked BaseTable. For now
      // we surface the raw ID with a marker so it's visibly suspicious.
      return <span className="doc-value-relation">{`<deleted: ${String(value)}>`}</span>;
    case "file":
    case "attachment": {
      if (Array.isArray(value)) {
        return (
          <ul className="doc-file-list">
            {value.map((f, i) => (
              <li key={i}>{describeFile(f)}</li>
            ))}
          </ul>
        );
      }
      return <span>{describeFile(value)}</span>;
    }
    case "approval":
      // Phase A keeps approvals minimal. The full FormApproval lookup chain
      // (submission → approvals → approver users) lands in a follow-up PR;
      // see TODO in the spec.
      return renderApprovalSummary(value);
    case "text":
    default:
      return <span>{stringify(value)}</span>;
  }
}

// ─── Sub-helpers ───────────────────────────────────────────

function toBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v === "true" || v === "yes" || v === "1";
  if (typeof v === "number") return v !== 0;
  return Boolean(v);
}

function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function resolveSingleOption(value: unknown, ctx: RenderCtx): string {
  const cfg = ctx.fieldConfig as DocFieldDef | undefined;
  const opts = cfg?.options ?? (cfg?.config as { options?: unknown[] } | undefined)?.options;
  if (Array.isArray(opts)) {
    // Options can be either string[] (legacy) or { value, label }[] (extended).
    const found = (opts as unknown[]).find((o) => {
      if (typeof o === "string") return o === value;
      if (o && typeof o === "object" && "value" in o) return (o as { value: unknown }).value === value;
      return false;
    });
    if (found) {
      return typeof found === "string" ? found : ((found as { label?: string }).label ?? String(value));
    }
  }
  return String(value);
}

function resolveMultiOption(value: unknown, ctx: RenderCtx): string {
  const arr = Array.isArray(value) ? value : [value];
  return arr.map((v) => resolveSingleOption(v, ctx)).join(", ");
}

function describeFile(v: unknown): string {
  if (!v) return "—";
  if (typeof v === "string") return v;
  if (typeof v === "object") {
    const f = v as { filename?: string; name?: string; size?: number; url?: string };
    const name = f.filename ?? f.name ?? f.url ?? "file";
    if (typeof f.size === "number") return `${name} (${humanBytes(f.size)})`;
    return name;
  }
  return String(v);
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderApprovalSummary(value: unknown): React.ReactNode {
  // The approval value is typically `{ action, approverName, comment, at }`
  // when the form filled it in directly. Until we wire up FormApproval row
  // joins (Phase A out-of-scope), surface whatever shape we receive.
  if (!value || typeof value !== "object") return <span>{String(value ?? "—")}</span>;
  const v = value as { action?: string; approverName?: string; comment?: string; at?: string };
  const verb = v.action === "approve" ? "Approved" : v.action === "reject" ? "Rejected" : "Decision";
  const who = v.approverName ?? "an approver";
  const when = v.at ? safeFormat(v.at, "d MMM yyyy") : "";
  const cm = v.comment ? `: ${v.comment}` : "";
  return (
    <span>
      {verb} by {who}
      {when ? ` on ${when}` : ""}
      {cm}
    </span>
  );
}

function renderRichText(value: unknown): React.ReactNode {
  // One renderer for both stored shapes. A Tiptap document becomes a fixed set
  // of tags with only safe links and images; a string becomes paragraphs of
  // escaped text, so a string that holds HTML shows that HTML as text. This
  // page is also opened by the server's own browser to print the PDF, so
  // stored markup must never run here.
  const html = richTextToHtml(value);
  if (html) return <div className="doc-rich" dangerouslySetInnerHTML={{ __html: html }} />;
  return <span>{stringify(value)}</span>;
}

function renderCommentContent(content: unknown): React.ReactNode {
  if (typeof content === "string") return <p>{content}</p>;
  if (content && typeof content === "object" && "type" in (content as object)) {
    // Tiptap document. Walk the tree and render plaintext paragraphs — the
    // document view doesn't need full Tiptap fidelity.
    return <p>{tiptapToText(content)}</p>;
  }
  return <p>{stringify(content)}</p>;
}

function tiptapToText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { text?: string; content?: unknown[] };
  if (typeof n.text === "string") return n.text;
  if (Array.isArray(n.content)) return n.content.map(tiptapToText).join("");
  return "";
}

function nodeLabelByRef(nodes: DocNodeDef[], ref: string): string {
  return nodes.find((n) => n.ref === ref)?.label ?? ref;
}

function safeFormat(iso: string, pattern: string): string {
  try {
    return format(new Date(iso), pattern);
  } catch {
    return iso;
  }
}
