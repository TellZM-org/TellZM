"use client";

import { use } from "react";
import { ProjectGate } from "../../../../../src/components/access/ProjectUnavailable";

export default function ProjectLayout(props: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = use(props.params);
  return <ProjectGate projectId={projectId}>{props.children}</ProjectGate>;
}
