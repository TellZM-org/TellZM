"use client";

import { TeamDashboard } from "../../../../../src/components/teams/TeamDashboard";

export default function TeamDashboardPage({
  params,
}: {
  params: { workspaceSlug: string; teamId: string };
}) {
  return <TeamDashboard teamId={params.teamId} workspaceSlug={params.workspaceSlug} />;
}
