"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, X, Download } from "lucide-react";
import { useAppTemplates, useInstallTemplate } from "../../hooks/useAppTemplates";
import { useCompanySlug } from "../../hooks/useCompanySlug";

export function AppTemplatesGallery({
  workspaceId,
  workspaceSlug,
  onClose,
}: {
  workspaceId: string;
  workspaceSlug: string;
  onClose: () => void;
}) {
  const companySlug = useCompanySlug();
  const { data: templates, isLoading } = useAppTemplates();
  const install = useInstallTemplate(workspaceId);
  const router = useRouter();
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleInstall = async (templateId: string) => {
    setError(null);
    setInstallingId(templateId);
    try {
      const result = await install.mutateAsync({ templateId });
      onClose();
      router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${result.app.slug}`);
    } catch (e) {
      setError((e as Error).message ?? "Install failed");
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-3xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-border)]">
          <div>
            <h2 className="text-lg font-semibold">Install from template</h2>
            <p className="text-sm text-[var(--color-text-muted)] mt-0.5">
              Pre-built app blueprints — installs all components and wires in one shot.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)]"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex-1 overflow-auto p-6">
          {isLoading && (
            <div className="flex items-center justify-center h-32">
              <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
            </div>
          )}

          {!isLoading && templates && templates.length === 0 && (
            <div className="text-sm text-[var(--color-text-muted)] text-center py-8">
              No templates available.
            </div>
          )}

          {!isLoading && templates && templates.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {templates.map((tpl) => {
                const isInstalling = installingId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="border border-[var(--color-border)] rounded-lg p-4 flex flex-col gap-3"
                  >
                    <div className="flex-1">
                      <h3 className="font-medium">{tpl.name}</h3>
                      <p className="text-sm text-[var(--color-text-muted)] mt-1 line-clamp-3">
                        {tpl.description}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <span className="px-2 py-0.5 rounded bg-[var(--color-bg)] border border-[var(--color-border)]">
                        {tpl.previewComponentCount} components
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[var(--color-bg)] border border-[var(--color-border)]">
                        {tpl.previewWires.length} wires
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[var(--color-bg)] border border-[var(--color-border)]">
                        v{tpl.version}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={isInstalling}
                      onClick={() => handleInstall(tpl.id)}
                      className="flex items-center justify-center gap-1.5 mt-2 px-3 py-1.5 text-sm rounded bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isInstalling ? (
                        <>
                          <Loader2 size={12} className="animate-spin" />
                          Installing…
                        </>
                      ) : (
                        <>
                          <Download size={12} />
                          Install
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {error && (
            <div className="mt-4 p-3 rounded text-sm bg-[var(--color-danger)]/10 text-[var(--color-danger)]">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
