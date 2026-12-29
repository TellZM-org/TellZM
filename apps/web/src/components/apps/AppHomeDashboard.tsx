"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, Loader2, Edit3, ClipboardList, Folder, Workflow, Calendar, FileText } from "lucide-react";
import type { AppComponent, AppComponentKind, AppSummary } from "@axon/shared-types";
import { useAppBuilder } from "../../hooks/useAppBuilder";
import { useAppInstances, useCreateInstance } from "../../hooks/useAppInstances";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { componentText, kindText, recordText } from "../../lib/closed-app-parts";

const KIND_ICON: Record<AppComponentKind, typeof Folder> = {
  FORM: ClipboardList,
  PROJECT: Folder,
  PROCESS: Workflow,
  SUB_CALENDAR: Calendar,
  WORKFLOW: ClipboardList,
  PAGE: FileText,
};

/**
 * App home dashboard. Lays out:
 *   - Primary action CTA (links to the form / opens the builder)
 *   - Active instance list (clickable rows → instance page)
 *   - Per-component summary widgets (just labels for v1; full widget content
 *     ships incrementally — the link surface is what matters)
 */
export function AppHomeDashboard({
  workspaceSlug,
  app,
}: {
  workspaceSlug: string;
  app: AppSummary;
}) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const isEntrySent = useSearchParams().get("sent") === "1";
  const { data: detail } = useAppBuilder(app.id);
  const { data: instancesResp, isLoading: instLoading, isWaiting } = useAppInstances(app.id, "active", isEntrySent);
  const createInstance = useCreateInstance(app.id);

  const components = detail?.components ?? [];
  const primaryAction = components.find((c) => c.id === app.primaryActionComponentId) ?? null;
  // Until the components are there, nobody knows whether the start is closed to the person.
  const isStartUnknown = app.primaryActionComponentId !== null && detail === undefined;
  const instances = instancesResp?.items ?? [];

  const handlePrimary = async () => {
    // For v1: if the primary-action component is a Form, navigate to its standalone view
    // (after submission, the form-submitted trigger fires and the wire chain creates an instance).
    // If no primary component is set, create a manual instance.
    if (primaryAction && primaryAction.kind === "FORM") {
      router.push(
        `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/forms/${primaryAction.primitiveId}/fill?app=${encodeURIComponent(app.slug)}`,
      );
      return;
    }
    if (primaryAction && primaryAction.kind === "PROJECT") {
      router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${primaryAction.primitiveId}`);
      return;
    }
    // Fallback: manual instance creation
    const name = prompt(`New instance of "${app.name}"`);
    if (!name) return;
    try {
      const created = await createInstance.mutateAsync({ name });
      router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}/${created.id}`);
    } catch (e) {
      alert((e as Error).message ?? "Failed to create instance");
    }
  };

  return (
    <div className="flex flex-col h-full overflow-auto">
      {/* Hero */}
      <div className="px-6 py-6 border-b border-[var(--color-border)]">
        <div className="max-w-3xl">
          <div className="flex items-start gap-4">
            <div
              className="w-12 h-12 rounded shrink-0"
              style={{ backgroundColor: app.color }}
            />
            <div className="flex-1 min-w-0">
              <h1 className="text-2xl font-semibold">{app.name}</h1>
              {app.description && (
                <p className="text-sm text-[var(--color-text-muted)] mt-1">{app.description}</p>
              )}
              <div className="flex items-center gap-3 mt-3 text-xs text-[var(--color-text-muted)]">
                <span>{components.length} components</span>
                <span>·</span>
                <span>{instances.length} active</span>
                <span>·</span>
                <span>v{app.designVersion}</span>
              </div>
            </div>
            {app.canEdit && (
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}/builder`}
                className="flex items-center gap-1 text-sm px-3 py-1.5 rounded border border-[var(--color-border)] hover:bg-[var(--color-surface)]"
              >
                <Edit3 size={12} />
                Edit
              </Link>
            )}
          </div>

          {primaryAction?.closed ? (
            <p className="mt-5 text-sm text-text-muted">
              This app starts with a {kindText(primaryAction.kind)} you cannot open.
            </p>
          ) : (
            <button
              type="button"
              onClick={handlePrimary}
              disabled={createInstance.isPending || isStartUnknown}
              className="mt-5 flex items-center gap-2 px-4 py-2.5 text-sm rounded text-white bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            >
              <Plus size={14} />
              {primaryAction ? `Start: ${primaryAction.label}` : `New ${app.name.toLowerCase()} instance`}
            </button>
          )}
          {!primaryAction && !isStartUnknown && app.canEdit && (
            <div className="mt-2 text-xs text-[var(--color-text-muted)]">
              No primary action set. Open the{" "}
              <Link href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}/builder`} className="underline">
                builder
              </Link>{" "}
              to designate one.
            </div>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 px-6 py-6 grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-6 max-w-6xl">
        {/* Active instances */}
        <section>
          <h2 className="text-sm uppercase tracking-wide text-[var(--color-text-muted)] mb-3">
            Active ({instances.length})
          </h2>
          {instLoading && (
            <div className="flex items-center justify-center h-32">
              <Loader2 size={18} className="animate-spin text-[var(--color-text-muted)]" />
            </div>
          )}
          {!instLoading && instances.length === 0 && isWaiting && (
            <div className="border border-[var(--color-border)] rounded-lg p-6 text-center text-sm text-[var(--color-text)] bg-[var(--color-surface)]">
              Your entry was received. Its record is being made…
            </div>
          )}
          {!instLoading && instances.length === 0 && !isWaiting && (
            <div className="border border-dashed border-[var(--color-border)] rounded-lg p-8 text-center text-sm text-[var(--color-text-muted)]">
              No active instances yet. Click the primary action button above to start the first one.
            </div>
          )}
          {!instLoading && instances.length > 0 && (
            <div className="space-y-1.5">
              {instances.map((i) => (
                <Link
                  key={i.id}
                  href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}/${i.id}`}
                  className="block p-3 border border-[var(--color-border)] rounded hover:bg-[var(--color-surface)] transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <span className={`truncate ${i.closed ? "text-text-muted" : "font-medium"}`}>{recordText(i)}</span>
                    <span className="text-xs text-[var(--color-text-muted)] shrink-0 ml-2">
                      {new Date(i.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-[var(--color-text-muted)]">
                    <span>by {i.createdByName}</span>
                    {i.projectId && <span>· project</span>}
                    {i.processInstanceId && <span>· process</span>}
                    {i.calendarEventIds.length > 0 && <span>· {i.calendarEventIds.length} cal</span>}
                    {i.closedKinds?.map((kind) => <span key={kind}>· {kindText(kind)} closed to you</span>)}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Per-component widgets — list only for v1 */}
        <aside>
          <h2 className="text-sm uppercase tracking-wide text-[var(--color-text-muted)] mb-3">
            Components
          </h2>
          {components.length === 0 ? (
            <div className="text-xs text-[var(--color-text-muted)]">
              No components yet.
            </div>
          ) : (
            <div className="space-y-1">
              {components.map((c) => {
                const Icon = KIND_ICON[c.kind];
                const href = primitiveLink(companySlug, workspaceSlug, c);
                if (href === null) {
                  return (
                    <div key={c.id} className="flex items-center gap-2 p-2 text-sm text-text-muted">
                      <Icon size={13} className="shrink-0" />
                      <span className="flex-1 truncate">{componentText(c)}</span>
                    </div>
                  );
                }
                return (
                  <Link
                    key={c.id}
                    href={href}
                    className="flex items-center gap-2 p-2 rounded hover:bg-[var(--color-surface)] text-sm"
                  >
                    <Icon size={13} className="text-[var(--color-text-muted)] shrink-0" />
                    <span className="flex-1 truncate">{c.label}</span>
                    <span className="text-[10px] uppercase text-[var(--color-text-muted)]">
                      {c.kind.replace("_", " ")}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Null for a component that is closed to the person. */
function primitiveLink(companySlug: string, workspaceSlug: string, c: AppComponent): string | null {
  if (c.primitiveId === null) return null;
  switch (c.kind) {
    case "FORM": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/forms/${c.primitiveId}`;
    case "PROJECT": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${c.primitiveId}`;
    case "PROCESS": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/templates/${c.primitiveId}`;
    case "SUB_CALENDAR": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/calendar`;
    case "WORKFLOW": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/workflows`;
    case "PAGE": return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${c.primitiveId}`;
  }
}
