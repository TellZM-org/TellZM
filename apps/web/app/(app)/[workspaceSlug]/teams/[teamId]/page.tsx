"use client";

import { use } from "react";
import { TeamDashboard } from "../../../../../src/components/teams/TeamDashboard";

export default function TeamDashboardPage(props: { params: Promise<{ workspaceSlug: string; teamId: string }> }) {
  const params = use(props.params);
  return <TeamDashboard teamId={params.teamId} workspaceSlug={params.workspaceSlug} />;
}
