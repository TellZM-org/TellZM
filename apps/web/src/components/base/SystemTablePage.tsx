"use client";

import Link from "next/link";
import { ArrowLeft, Loader2, ExternalLink } from "lucide-react";
import type { ProjectedRecord, SystemTableKey } from "@axon/shared-types";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { useSystemRecords } from "../../hooks/useSystemTable";
import { TableGrid } from "./TableGrid";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type Props = {
  workspaceSlug: string;
  systemKey: SystemTableKey;
  title: string;
  description: string;
  canonicalPath?: (record: ProjectedRecord) => string | null;
};

export function SystemTablePage({
  workspaceSlug,
  systemKey,
  title,
  description,
  canonicalPath,
}: Props) {
  const companySlug = useCompanySlug();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w: { slug: string }) => w.slug === workspaceSlug);
  const workspaceId = workspace?.id as string | undefined;
  const { data, isLoading } = useSystemRecords(systemKey, workspaceId);

  return (
    <div className="p-8 max-w-7xl">
      <div className="mb-4">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text no-underline"
        >
          <ArrowLeft size={12} /> Data
        </Link>
        <h1 className="text-xl font-semibold text-text mt-2">{title}</h1>
        <p className="text-sm text-text-muted mt-1">{description}</p>
        <div className="text-[11px] text-text-muted mt-2 italic">
          System table — read-only. Edit via the canonical UI.
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="animate-spin text-text-muted" />
        </div>
      ) : data ? (
        <TableGrid
          fields={data.fields}
          records={data.items}
          readOnly
          onRecordOpen={
            canonicalPath
              ? (record) => {
                  const path = canonicalPath(record);
                  if (path) window.location.href = `/${workspaceSlug}${path}`;
                }
              : undefined
          }
        />
      ) : null}

      {canonicalPath && (
        <div className="mt-3 text-[11px] text-text-muted italic flex items-center gap-1">
          <ExternalLink size={10} />
          Click any row's expand icon to open it in the canonical UI.
        </div>
      )}
    </div>
  );
}
