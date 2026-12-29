"use client";

import { useState, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Edit3, Package } from "lucide-react";
import { useIsGuest, useMe, useWorkspaceMembers, useWorkspaces } from "../../../../src/hooks/useWorkspace";
import { useApps, useCreateApp } from "../../../../src/hooks/useApps";
import { AppTemplatesGallery } from "../../../../src/components/apps/AppTemplatesGallery";
import { Refused } from "../../../../src/components/access/ViewOnly";
import type { CreateAppInput } from "@axon/shared-types";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";

const PALETTE = ["#7C6FF7", "#FBBF24", "#34D399", "#FB923C", "#60A5FA", "#F87171"];

export default function AppsGalleryPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const { data: apps, isLoading } = useApps(workspace?.id ?? "");
  const createApp = useCreateApp(workspace?.id ?? "");
  const isGuest = useIsGuest(workspace?.id);
  const router = useRouter();
  // The same question as on the server: the templates are for an owner or an admin. Unknown until the members are there.
  const { data: me } = useMe();
  const { data: members } = useWorkspaceMembers(workspace?.id);
  const myRole = members?.find((member) => member.userId === me?.id)?.role;
  const installRefused = myRole === "MEMBER" ? "Only an owner or an admin can install an app from a template." : undefined;

  const [creating, setCreating] = useState(false);
  const [showingTemplates, setShowingTemplates] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(PALETTE[0]!);
  const [error, setError] = useState<string | null>(null);

  if (!workspace) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const submit = async () => {
    setError(null);
    if (!name.trim()) {
      setError("Name is required");
      return;
    }
    try {
      const input: CreateAppInput = { name: name.trim(), color };
      const created = await createApp.mutateAsync(input);
      setCreating(false);
      setName("");
      router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/apps/${created.slug}/builder`);
    } catch (e) {
      setError((e as Error).message ?? "Create failed");
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)] text-[var(--color-text)]">
      <header className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)]">
        <h1 className="text-2xl font-semibold">Apps</h1>
        <div className="flex items-center gap-2">
          {!isGuest && (
            <>
              <Refused reason={installRefused}><button
                type="button"
                onClick={() => setShowingTemplates(true)}
                disabled={installRefused !== undefined}
                className="disabled:opacity-50 flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--color-border)] text-sm hover:bg-[var(--color-surface)]"
              >
                <Package size={14} />
                Install from template
              </button></Refused>
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[var(--color-accent)] text-white text-sm hover:bg-[var(--color-accent-hover)]"
              >
                <Plus size={14} />
                New app
              </button>
            </>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-auto p-6">
        {isLoading && (
          <div className="flex items-center justify-center h-32">
            <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
          </div>
        )}

        {!isLoading && apps && apps.length === 0 && (
          <div className="max-w-md mx-auto mt-12 text-center">
            <h2 className="text-lg font-medium mb-2">No apps yet</h2>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
              Compose an app from forms, projects, processes, calendar overlays, and workflows. Apps tie the platform's primitives together to serve a goal — a marketing campaign manager, a content generation engine, a promotions tracker.
            </p>
            {!isGuest && (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="px-4 py-2 rounded bg-[var(--color-accent)] text-white text-sm hover:bg-[var(--color-accent-hover)]"
              >
                Build your first app
              </button>
            )}
          </div>
        )}

        {!isLoading && apps && apps.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-w-5xl">
            {apps.map((app) => (
              <Link
                key={app.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/apps/${app.slug}`}
                className="block p-4 border border-[var(--color-border)] rounded-lg hover:bg-[var(--color-surface)] transition-colors"
              >
                <div className="flex items-start gap-3">
                  <div
                    className="w-10 h-10 rounded shrink-0"
                    style={{ backgroundColor: app.color }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-medium truncate">{app.name}</h3>
                      {app.canEdit && (
                        <Link
                          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/apps/${app.slug}/builder`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] flex items-center gap-1"
                        >
                          <Edit3 size={11} />
                          Edit
                        </Link>
                      )}
                    </div>
                    {app.description && (
                      <p className="text-sm text-[var(--color-text-muted)] line-clamp-2 mt-1">{app.description}</p>
                    )}
                    <div className="flex gap-3 mt-2 text-xs text-[var(--color-text-muted)]">
                      <span>{app.componentCount} components</span>
                      <span>·</span>
                      <span>{app.instanceCount} active</span>
                    </div>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {showingTemplates && (
        <AppTemplatesGallery
          workspaceId={workspace.id}
          workspaceSlug={params.workspaceSlug}
          onClose={() => setShowingTemplates(false)}
        />
      )}

      {creating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setCreating(false)}>
          <div
            className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-md p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold mb-4">New app</h3>
            <div className="flex flex-col gap-3">
              <div>
                <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  autoFocus
                  className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                  placeholder="Marketing Campaign Manager"
                />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Theme colour</label>
                <div className="flex gap-2 mt-1">
                  {PALETTE.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`w-7 h-7 rounded-full border-2 transition-transform ${
                        color === c ? "border-[var(--color-text)] scale-110" : "border-transparent"
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
              {error && <div className="text-sm text-[var(--color-danger)]">{error}</div>}
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="px-4 py-2 text-sm rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!name.trim() || createApp.isPending}
                className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
              >
                {createApp.isPending ? "Creating…" : "Create + open builder"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
