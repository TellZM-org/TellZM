"use client";

import { useQuery } from "@tanstack/react-query";
import { CrossEntityRelations } from "../base/CrossEntityRelations";
import { api } from "../../lib/api-client";

type Props = {
  taskId: string;
  workspaceId: string;
};

type FieldInfo = {
  id: string;
  name: string;
  config: { targetTableId: string; inverseFieldId?: string };
};

export function CrossEntitySection({ taskId, workspaceId }: Props) {
  const { data: fields } = useQuery({
    queryKey: ["crossEntityFields", "task", workspaceId],
    queryFn: async () => {
      const allFields = await api.get<Array<{ id: string; name: string; type: string; config: Record<string, unknown> }>>(`/workspaces/${workspaceId}/base-tables/system-fields?entityType=task`);
      return allFields
        .filter((f) => f.type === "relation")
        .map((f): FieldInfo => ({
          id: f.id,
          name: f.name,
          config: f.config as FieldInfo["config"],
        }));
    },
    enabled: !!workspaceId,
  });

  if (!fields || fields.length === 0) return null;

  return (
    <div className="px-4 py-3 border-b border-border space-y-3">
      <h3 className="text-xs font-medium text-text-muted uppercase tracking-wide">Linked Data</h3>
      {fields.map((f) => (
        <CrossEntityRelations
          key={f.id}
          entityType="task"
          entityId={taskId}
          workspaceId={workspaceId}
          fieldId={f.config.inverseFieldId ?? f.id}
          fieldName={f.name}
          sourceTableId={f.config.targetTableId}
          sourceTableName={f.name}
        />
      ))}
    </div>
  );
}
