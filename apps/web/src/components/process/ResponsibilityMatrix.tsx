"use client";

import Link from "next/link";
import { Crown } from "lucide-react";
import { personName } from "../../lib/person-name";
import type { ResponsibilityMatrix as Matrix } from "../../hooks/useProcessTemplates";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type Props = {
  workspaceSlug: string;
  matrix: Matrix;
};

export function ResponsibilityMatrix({ workspaceSlug, matrix }: Props) {
  const companySlug = useCompanySlug();
  if (matrix.processes.length === 0) {
    return (
      <div className="text-center py-16 border border-dashed border-border rounded-lg text-text-muted">
        <p className="text-sm">No active processes yet — mark a project as a process first.</p>
      </div>
    );
  }

  return (
    <div className="border border-border rounded-lg overflow-x-auto">
      <table className="w-full border-collapse">
        <thead className="bg-surface-2">
          <tr>
            <th className="sticky left-0 bg-surface-2 z-10 px-3 py-2 text-left text-[11px] uppercase tracking-wide text-text-muted font-medium border-r border-border min-w-[200px]">
              Process
            </th>
            <th className="px-3 py-2 text-left text-[11px] uppercase tracking-wide text-text-muted font-medium border-r border-border">
              Responsible
            </th>
            {matrix.teams.map((team) => (
              <th
                key={team.id}
                className="px-3 py-2 text-center text-[11px] uppercase tracking-wide font-medium border-r border-border last:border-r-0"
              >
                <span
                  className="inline-block px-2 py-0.5 rounded"
                  style={{
                    backgroundColor: (team.color ?? "#7C6FF7") + "22",
                    color: team.color ?? "#7C6FF7",
                  }}
                >
                  {team.name}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.processes.map((p) => (
            <tr key={p.id} className="border-t border-border hover:bg-surface-2/30">
              <td className="sticky left-0 bg-bg z-10 px-3 py-2.5 border-r border-border">
                <Link
                  href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/${p.id}`}
                  className="text-sm text-text font-medium hover:text-accent"
                >
                  {p.name}
                </Link>
              </td>
              <td className="px-3 py-2.5 border-r border-border text-xs text-text">
                {personName(p.responsibleUser)}
              </td>
              {matrix.teams.map((team) => {
                const cell = p.cells[team.id];
                const isOwner = team.id === p.ownerTeamId;
                if (!cell || cell.taskCount === 0) {
                  return (
                    <td
                      key={team.id}
                      className="px-3 py-2.5 text-center border-r border-border last:border-r-0"
                    >
                      <span className="text-text-muted opacity-30">—</span>
                    </td>
                  );
                }
                return (
                  <td
                    key={team.id}
                    className="px-3 py-2.5 text-center border-r border-border last:border-r-0"
                  >
                    <span
                      className={`inline-flex items-center gap-1 text-xs tabular-nums ${
                        isOwner ? "text-accent font-medium" : "text-text"
                      }`}
                    >
                      {isOwner && <Crown size={10} />}
                      {cell.taskCount}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
