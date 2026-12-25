"use client";

import { useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { Plus, Loader2, Boxes } from "lucide-react";
import { useIsGuest, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useSpaces, useCreateSpace, useSpaceTemplates } from "../../../../src/hooks/useSpaces";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { AllSpacesEntriesView } from "../../../../src/components/spaces/AllSpacesEntriesView";
import type { CreateSpaceInput, SpaceTemplateDTO } from "@axon/shared-types";

const SPACE_COLORS = [
  "#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA",
  "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8",
];

type Tab = "entries" | "spaces";

export default function SpacesPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const companySlug = useCompanySlug();
  const workspaceSlug = params?.workspaceSlug ?? "";
  const { data: workspace } = useWorkspaceBySlug(workspaceSlug || undefined);
  const workspaceId = workspace?.id ?? "";
  const isGuest = useIsGuest(workspace?.id);

  const { data: spaces, isLoading } = useSpaces(workspaceId || undefined);
  const { data: templates } = useSpaceTemplates(workspaceId || undefined);
  const createMutation = useCreateSpace(workspaceId);

  const [tab, setTab] = useState<Tab>("entries");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState(SPACE_COLORS[0]!);
  const [icon, setIcon] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || !workspaceId) return;
    const input: CreateSpaceInput = { name: trimmed, color, icon, templateId };
    const space = await createMutation.mutateAsync(input);
    setCreating(false);
    setName("");
    setIcon(null);
    setTemplateId(undefined);
    router.push(`/${params!.workspaceSlug}/spaces/${space.id}`);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="flex items-center gap-2">
            <Boxes size={20} className="text-accent" />
            <h1 className="text-2xl font-semibold text-text">Spaces</h1>
          </div>
          <p className="text-sm text-text-muted mt-1">
            Collaborative spaces for notes, discussions, and structured knowledge.
          </p>
        </div>
        {!isGuest && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
          >
            <Plus size={14} /> Create Space
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-4 border-b border-border">
        {(["entries", "spaces"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-3 py-1.5 text-sm -mb-px border-b-2 transition-colors ${
              tab === t
                ? "border-accent text-text font-medium"
                : "border-transparent text-text-muted hover:text-text"
            }`}
          >
            {t === "entries" ? "All entries" : "Spaces"}
          </button>
        ))}
      </div>

      {creating && (
        <div className="mb-6 border border-border rounded-lg bg-surface p-4 space-y-3">
          <input
            type="text"
            value={name}
            autoFocus
            placeholder="Space name (e.g. Knowledge Base)"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCreate();
              if (e.key === "Escape") { setCreating(false); setName(""); }
            }}
            className="w-full bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
          />

          <div className="flex items-center gap-2">
            <span className="text-xs text-text-muted">Color:</span>
            {SPACE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                className={`w-5 h-5 rounded-full border-2 transition-all ${color === c ? "border-text scale-110" : "border-transparent"}`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>

          {templates && templates.length > 0 && (
            <div>
              <span className="text-xs text-text-muted block mb-1">Template (optional):</span>
              <select
                value={templateId ?? ""}
                onChange={(e) => setTemplateId(e.target.value || undefined)}
                className="bg-bg border border-border rounded-md px-3 py-1.5 text-sm text-text focus:outline-none focus:border-accent"
              >
                <option value="">None -- blank space</option>
                {templates.map((t: SpaceTemplateDTO) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.fieldCount} fields)</option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={!name.trim() || createMutation.isPending}
              className="px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50 transition-colors"
            >
              {createMutation.isPending ? "Creating..." : "Create"}
            </button>
            <button
              type="button"
              onClick={() => { setCreating(false); setName(""); }}
              className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!spaces || spaces.length === 0 ? (
        <div className="border border-dashed border-border rounded-xl p-12 text-center">
          <Boxes size={48} className="mx-auto text-text-muted/30 mb-4" />
          <h2 className="text-lg font-medium text-text mb-1">No spaces yet</h2>
          <p className="text-sm text-text-muted mb-4 max-w-sm mx-auto">
            {isGuest
              ? "Spaces hold the notes, discussions and structured data of the team. Members of the workspace make them."
              : "Create a space to organize notes, discussions, and structured data with your team."}
          </p>
          {!isGuest && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
            >
              <Plus size={14} /> Create your first space
            </button>
          )}
        </div>
      ) : tab === "entries" ? (
        <AllSpacesEntriesView spaces={spaces} workspaceSlug={workspaceSlug} companySlug={companySlug} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {spaces.map((space) => (
            <button
              key={space.id}
              type="button"
              // Honour the space's configured default view: board-default
              // spaces open on their board, list-default on the entries list.
              // The in-space List/Board tabs still switch freely.
              onClick={() =>
                router.push(
                  `/${params!.workspaceSlug}/spaces/${space.id}${space.defaultView === "board" ? "/board" : ""}`,
                )
              }
              className="block text-left border border-border rounded-lg bg-surface hover:bg-surface-2/50 transition-colors p-4 group"
            >
              <div className="flex items-center gap-2 mb-1">
                <div
                  className="w-3 h-3 rounded-full flex-shrink-0"
                  style={{ backgroundColor: space.color ?? "var(--color-accent)" }}
                />
                <h3 className="text-sm font-medium text-text truncate flex-1">
                  {space.icon && <span className="mr-1">{space.icon}</span>}
                  {space.name}
                </h3>
                <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full flex-shrink-0">
                  {space.entryCount} {space.entryCount === 1 ? "entry" : "entries"}
                </span>
              </div>
              {space.description && (
                <p className="text-xs text-text-muted line-clamp-2 mt-1">{space.description}</p>
              )}
              {space.categories.length > 0 && (
                <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                  {space.categories.slice(0, 4).map((cat) => (
                    <span
                      key={cat.id}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted"
                    >
                      {cat.name}
                    </span>
                  ))}
                  {space.categories.length > 4 && (
                    <span className="text-[10px] text-text-muted">+{space.categories.length - 4}</span>
                  )}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
