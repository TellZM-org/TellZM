"use client";

import type { ReactNode } from "react";
import { useParams } from "next/navigation";
import { useMyCapabilities } from "../../../hooks/useCapabilities";
import { useIsGuest, useWorkspaceBySlug } from "../../../hooks/useWorkspace";
import { WorkAccess } from "../../access/ViewOnly";

type Props = { sourceType: string; setting: string | undefined; children: (editMode: string) => ReactNode };

/**
 * How an embed on a page behaves for this person. The block's setting says what the page wants; the server also asks
 * for the right: a guest changes no task and no record, and the steps of a routine need the right to manage routines
 * (spec 086, FR-015). Which tasks of a project the person may change, the view of the project asks for each (spec 088).
 * An embed that is read only stays so, and nothing is asked for it.
 */
export function EmbedEditMode({ sourceType, setting = "readonly", children }: Props) {
  if (setting === "readonly") return children(setting);
  return <AskedEditMode sourceType={sourceType} setting={setting}>{children}</AskedEditMode>;
}

function AskedEditMode({ sourceType, setting, children }: Props & { setting: string }) {
  const params = useParams<{ workspaceSlug?: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const isRoutine = sourceType === "routine";
  const isGuest = useIsGuest(isRoutine ? undefined : workspace?.id);
  const { hasCapability } = useMyCapabilities(isRoutine ? workspace?.id : undefined);
  const may = workspace !== undefined && (isRoutine ? hasCapability("manage_routines") : !isGuest);
  const view = children(may ? setting : "readonly");
  return sourceType === "project" ? <WorkAccess workspaceId={workspace?.id}>{view}</WorkAccess> : view;
}
