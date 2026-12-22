"use client";

import { Suspense, use } from "react";
import { PageSidebar } from "../../../../src/components/pages/PageSidebar";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";

function PagesLayoutInner({
  children,
  params,
}: {
  children: React.ReactNode;
  params: { workspaceSlug: string };
}) {
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);

  return (
    <div className="flex h-full">
      {workspace && (
        <Suspense>
          <PageSidebar
            workspaceId={workspace.id}
            workspaceSlug={params.workspaceSlug}
          />
        </Suspense>
      )}
      <div className="flex-1 min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}

export default function PagesLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ workspaceSlug: string }>;
  }
) {
  const params = use(props.params);

  const {
    children
  } = props;

  return (
    <Suspense>
      <PagesLayoutInner params={params}>{children}</PagesLayoutInner>
    </Suspense>
  );
}
