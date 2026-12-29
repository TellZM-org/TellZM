"use client";

import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api } from "../../lib/api-client";
import { Markdown } from "../ui/Markdown";
import type { DocSection } from "./ProjectDocumentEditor";

/** The document of a project, to read. */
export function ProjectDocumentSections({ projectId }: { projectId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ["project-document", projectId],
    queryFn: () => api.get<{ sections: DocSection[] }>(`/projects/${projectId}/document`),
  });

  if (isLoading || !data) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-text-muted">
        <Loader2 className="animate-spin mr-2" size={14} /> Loading document…
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {data.sections.map((s) => (
        <section key={s.key} className="border border-border rounded-lg bg-surface">
          <h2 className="px-5 py-3 text-sm font-semibold text-text border-b border-border">
            {s.title}
          </h2>
          <div className="px-5 py-4">
            {s.content.trim() === "" ? (
              <p className="text-xs italic text-text-muted">
                Empty — fill in this section from project settings.
              </p>
            ) : (
              <Markdown source={s.content} />
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
