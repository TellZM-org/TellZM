"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Loader2, Folder, Plus, Link2, Search, X } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import { useSpace, useSpaceRights } from "../../../../../../src/hooks/useSpaces";
import {
  useProjects,
  useSpaceProjects,
  useCreateSpaceProject,
  useLinkSpaceProject,
  useUnlinkSpaceProject,
} from "../../../../../../src/hooks/useProjects";
import { useMyCapabilities } from "../../../../../../src/hooks/useCapabilities";
import { useWorkRights } from "../../../../../../src/hooks/useWorkRights";

export default function SpaceProjectsPage() {
  const params = useParams<{ workspaceSlug: string; spaceId: string }>();
  const spaceId = params?.spaceId || "";
  const workspaceSlug = params?.workspaceSlug || "";
  const { data: space } = useSpace(spaceId);
  const { canManage } = useSpaceRights(spaceId || undefined);
  // Beside the role in the space the server asks the right for the project itself.
  const { mayCreateProjects, isSuccess: isRightsKnown } = useMyCapabilities(space?.workspaceId);
  const mayCreate = canManage && (!isRightsKnown || mayCreateProjects);
  const rights = useWorkRights(space?.workspaceId);
  const { data: projects, isLoading } = useSpaceProjects(spaceId || undefined);
  const { data: allProjects } = useProjects(space?.workspaceId);
  const createProject = useCreateSpaceProject(spaceId, space?.workspaceId);
  const linkProject = useLinkSpaceProject(spaceId, space?.workspaceId);
  const unlinkProject = useUnlinkSpaceProject(spaceId, space?.workspaceId);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    createProject.mutate({ name: n }, { onSuccess: () => { setName(""); setAdding(false); } });
  };

  // Workspace projects not already linked to this space, filtered by the search box.
  const linkable = useMemo(() => {
    const linkedIds = new Set((projects ?? []).map((p) => p.id));
    const q = linkQuery.trim().toLowerCase();
    return (allProjects ?? [])
      .filter((p) => !linkedIds.has(p.id) && rights.mayEditProject(p.id).allowed)
      .filter((p) => (q ? p.name.toLowerCase().includes(q) : true));
  }, [allProjects, projects, linkQuery, rights]);

  const mayLinkAll = (allProjects ?? []).every((p) => rights.mayEditProject(p.id).allowed);
  const mayLink = canManage && (allProjects === undefined || allProjects.length === 0 || allProjects.some((p) => rights.mayEditProject(p.id).allowed));

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-text flex items-center gap-2">
          <Folder size={18} /> Projects
        </h2>
        <div className="flex items-center gap-2">
          {mayLink && <Popover.Root open={linkOpen} onOpenChange={(o) => { setLinkOpen(o); if (!o) setLinkQuery(""); }}>
            <Popover.Trigger asChild>
              <button
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-border text-text hover:bg-surface-2 transition-colors"
              >
                <Link2 size={14} /> Link existing
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={4}
                className="z-50 w-72 rounded-md border border-border bg-surface shadow-lg p-1"
              >
                <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border">
                  <Search size={13} className="text-text-muted shrink-0" />
                  <input
                    autoFocus
                    value={linkQuery}
                    onChange={(e) => setLinkQuery(e.target.value)}
                    placeholder="Search projects…"
                    className="flex-1 bg-transparent text-xs text-text focus:outline-none"
                  />
                </div>
                <div className="max-h-64 overflow-y-auto py-1">
                  {!allProjects ? (
                    <div className="flex justify-center py-4"><Loader2 size={14} className="animate-spin text-text-muted" /></div>
                  ) : linkable.length === 0 ? (
                    <p className="px-2 py-3 text-xs text-text-muted text-center">
                      {linkQuery ? "No matching projects." : mayLinkAll ? "Every project is already linked." : "Your role does not let you change another project."}
                    </p>
                  ) : (
                    linkable.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={linkProject.isPending}
                        onClick={() =>
                          linkProject.mutate(p.id, { onSuccess: () => { setLinkOpen(false); setLinkQuery(""); } })
                        }
                        className="flex items-center gap-2 w-full px-2 py-1.5 text-xs text-left rounded hover:bg-surface-2 text-text disabled:opacity-50"
                      >
                        <Folder size={13} className="text-text-muted shrink-0" />
                        <span className="truncate">{p.name}</span>
                      </button>
                    ))
                  )}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>}
          {mayCreate && <button
            onClick={() => setAdding((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-white hover:bg-accent-hover transition-colors"
          >
            <Plus size={14} /> New project
          </button>}
        </div>
      </div>

      {adding && (
        <div className="flex items-center gap-2 mb-4">
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") { setAdding(false); setName(""); }
            }}
            placeholder="Project name"
            className="flex-1 px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
          />
          <button
            onClick={submit}
            disabled={createProject.isPending || !name.trim()}
            className="px-3 py-1.5 text-sm bg-accent text-white rounded-md disabled:opacity-50"
          >
            Create
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="animate-spin text-text-muted" />
        </div>
      ) : !projects || projects.length === 0 ? (
        <p className="text-sm text-text-muted">
          No projects linked to this space yet.{mayCreate && mayLink
            ? " Create one or link an existing project above."
            : mayCreate ? " Create one above." : mayLink ? " Link an existing project above." : ""}
        </p>
      ) : (
        <div className="space-y-2">
          {projects.map((p) => (
            <div
              key={p.id}
              className="group flex items-center gap-2 p-3 bg-surface rounded-lg border border-border hover:border-accent transition-colors"
            >
              <Link
                href={`/${workspaceSlug}/projects/${p.slug}`}
                className="flex-1 min-w-0 no-underline"
              >
                <div className="text-sm font-medium text-text truncate">{p.name}</div>
                {p.description && <div className="text-xs text-text-muted truncate">{p.description}</div>}
              </Link>
              {canManage && rights.mayEditProject(p.id).allowed && <button
                type="button"
                title="Unlink from this space (the project is kept)"
                disabled={unlinkProject.isPending}
                onClick={() => unlinkProject.mutate(p.id)}
                className="shrink-0 p-1.5 rounded-md text-text-muted opacity-0 group-hover:opacity-100 hover:bg-surface-2 hover:text-danger transition disabled:opacity-50"
              >
                <X size={14} />
              </button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
