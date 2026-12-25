"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, BarChart3 } from "lucide-react";
import {
  useProcessTemplate,
  useProcessDashboard,
  useProcessQueue,
} from "../../../../../../src/hooks/useProcessTemplates";
import { ImprovementDashboard } from "../../../../../../src/components/process/ImprovementDashboard";
import { isClosedAnswer } from "../../../../../../src/lib/closed-answer";
import { ProcessQueueBoard } from "../../../../../../src/components/process/ProcessQueueBoard";

export default function ProcessDashboardPage() {
  const params = useParams<{ workspaceSlug: string; processId: string }>();

  const { data: template, error } = useProcessTemplate(params?.processId);
  const { data: dashboard, isLoading } = useProcessDashboard(params?.processId, 30);
  const { data: queue } = useProcessQueue(params?.processId, "active");

  if (isClosedAnswer(error)) {
    return <div className="p-6 text-sm text-danger">Process not found.</div>;
  }

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <Link
        href={`/${params!.workspaceSlug}/processes/${params!.processId}`}
        className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text mb-2"
      >
        <ArrowLeft size={12} /> Back to process
      </Link>

      <div className="flex items-center gap-2 mb-6">
        <BarChart3 size={20} className="text-accent" />
        <h1 className="text-2xl font-semibold text-text">
          {template?.project.name ?? "Improvement Dashboard"}
        </h1>
      </div>

      {isLoading || !dashboard ? (
        <div className="text-sm text-text-muted py-8 text-center">Loading…</div>
      ) : (
        <ImprovementDashboard data={dashboard} />
      )}

      <section className="mt-10">
        <h2 className="text-sm font-semibold text-text uppercase tracking-wide mb-3">
          Active queue
        </h2>
        {queue ? (
          <ProcessQueueBoard workspaceSlug={params!.workspaceSlug} items={queue} />
        ) : (
          <div className="text-sm text-text-muted py-4">Loading queue…</div>
        )}
      </section>
    </div>
  );
}
