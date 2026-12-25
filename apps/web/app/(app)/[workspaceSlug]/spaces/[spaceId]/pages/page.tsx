"use client";

import { use } from "react";
import { LinkedPages } from "../../../../../../src/components/pages/LinkedPages";
import { useSpace, useSpaceRights } from "../../../../../../src/hooks/useSpaces";
import { useIsGuest } from "../../../../../../src/hooks/useWorkspace";
import { isClosedAnswer } from "../../../../../../src/lib/closed-answer";

export default function SpacePagesPage(props: { params: Promise<{ workspaceSlug: string; spaceId: string }> }) {
  const params = use(props.params);
  const { data: space, error } = useSpace(params.spaceId);
  const { canContribute } = useSpaceRights(params.spaceId);
  const isGuest = useIsGuest(space?.workspaceId);
  if (error && !space) {
    return (
      <div className="flex h-full items-center justify-center">
        <p role="alert" className="text-sm text-text-muted">{isClosedAnswer(error) ? "Space not found" : "The space could not be loaded. Try again in a moment."}</p>
      </div>
    );
  }
  return (
    <LinkedPages
      workspaceId={space?.workspaceId}
      workspaceSlug={params.workspaceSlug}
      place={{ kind: "space", id: space?.id ?? "" }}
      canAdd={canContribute && !isGuest}
    />
  );
}
