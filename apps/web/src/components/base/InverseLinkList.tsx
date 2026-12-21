"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import type { ProjectedRecord } from "@axon/shared-types";
import { api } from "../../lib/api-client";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type InverseGroup = {
  fromTableId: string;
  fromTableName: string;
  fromFieldId: string;
  fromFieldName: string;
  records: ProjectedRecord[];
};

type Props = {
  recordId: string;
  workspaceSlug: string;
};

export function InverseLinkList({ recordId, workspaceSlug }: Props) {
  const companySlug = useCompanySlug();
  const { data, isLoading } = useQuery({
    queryKey: ["base", "record", recordId, "inverse-links"],
    queryFn: () =>
      api.get<{ groups: InverseGroup[] }>(`/base-records/${recordId}/inverse-links`),
    enabled: !!recordId,
  });

  if (isLoading) return null;
  const groups = data?.groups ?? [];
  if (groups.length === 0) return null;

  return (
    <div className="mt-6 space-y-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-text-muted uppercase tracking-wider">
        <Link2 size={12} /> Linked from
      </div>
      {groups.map((group) => (
        <div key={`${group.fromTableId}-${group.fromFieldId}`} className="border border-border rounded-lg p-3 bg-surface">
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs font-medium text-text">
              {group.fromTableName}
              <span className="text-text-muted"> · {group.fromFieldName}</span>
            </div>
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data/${group.fromTableId}`}
              className="text-[10px] text-accent hover:text-accent-hover no-underline"
            >
              Open table
            </Link>
          </div>
          <div className="space-y-1">
            {group.records.slice(0, 10).map((r) => {
              const primary =
                typeof Object.values(r.values)[0] === "string"
                  ? String(Object.values(r.values)[0])
                  : r.id.slice(0, 8);
              return (
                <div
                  key={r.id}
                  className="text-xs text-text px-2 py-1 rounded hover:bg-surface-2 truncate"
                >
                  {primary}
                </div>
              );
            })}
            {group.records.length > 10 && (
              <div className="text-[10px] text-text-muted px-2">
                +{group.records.length - 10} more
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
