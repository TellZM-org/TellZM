"use client";

import { useEffect, useState } from "react";
import {
  Users,
  Building2,
  FolderKanban,
  CheckSquare,
  UserPlus,
} from "lucide-react";
import { api } from "../../../src/lib/api-client";
import { product } from "@edition/product";

type Stats = {
  totalUsers: number;
  activeUsers: number;
  totalWorkspaces: number;
  workspacesByPlan: Record<string, number>;
  totalProjects: number;
  totalTasks: number;
  recentSignups: number;
};

const PLAN_COLORS: Record<string, string> = {
  FREE: "var(--color-text-muted)",
  STARTER: "var(--color-info)",
  PRO: "var(--color-accent)",
  ENTERPRISE: "var(--color-success)",
};

const PLAN_ORDER = ["FREE", "STARTER", "PRO", "ENTERPRISE"];

export default function AdminDashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .get<Stats>("/admin/stats")
      .then(setStats)
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ color: "var(--color-text-muted)" }}
      >
        Loading...
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div
        className="flex h-full items-center justify-center"
        style={{ color: "var(--color-danger)" }}
      >
        {error ?? "Failed to load stats"}
      </div>
    );
  }

  const statCards = [
    {
      label: "Total Users",
      value: stats.totalUsers,
      sub: `${stats.activeUsers} active`,
      icon: Users,
      iconColor: "var(--color-accent)",
    },
    {
      label: "Workspaces",
      value: stats.totalWorkspaces,
      icon: Building2,
      iconColor: "var(--color-info)",
    },
    {
      label: "Projects",
      value: stats.totalProjects,
      icon: FolderKanban,
      iconColor: "var(--color-success)",
    },
    {
      label: "Tasks",
      value: stats.totalTasks,
      icon: CheckSquare,
      iconColor: "var(--color-warning)",
    },
    {
      label: "Signups (7d)",
      value: stats.recentSignups,
      icon: UserPlus,
      iconColor: "var(--color-danger)",
    },
  ];

  const totalWorkspaces = stats.totalWorkspaces || 1;

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-8">
      <h1
        className="text-2xl font-semibold"
        style={{ color: "var(--color-text)" }}
      >
        Admin Dashboard
      </h1>

      {/* Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {statCards.map((card) => (
          <div
            key={card.label}
            className="flex flex-col gap-3 rounded-lg border p-5"
            style={{
              backgroundColor: "var(--color-surface)",
              borderColor: "var(--color-border)",
            }}
          >
            <div className="flex items-center justify-between">
              <span
                className="text-sm font-medium"
                style={{ color: "var(--color-text-muted)" }}
              >
                {card.label}
              </span>
              <card.icon
                size={18}
                style={{ color: card.iconColor }}
              />
            </div>
            <span
              className="text-3xl font-bold"
              style={{ color: "var(--color-text)" }}
            >
              {card.value.toLocaleString()}
            </span>
            {card.sub && (
              <span
                className="text-xs"
                style={{ color: "var(--color-text-muted)" }}
              >
                {card.sub}
              </span>
            )}
          </div>
        ))}
      </div>

      {product.plans && (
        <div
          className="rounded-lg border p-6"
          style={{
            backgroundColor: "var(--color-surface)",
            borderColor: "var(--color-border)",
          }}
        >
          <h2
            className="mb-6 text-lg font-semibold"
            style={{ color: "var(--color-text)" }}
          >
            Plan Distribution
          </h2>
          <div className="space-y-4">
            {PLAN_ORDER.map((plan) => {
              const count = stats.workspacesByPlan[plan] ?? 0;
              const pct = Math.round((count / totalWorkspaces) * 100);

              return (
                <div key={plan} className="space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <span style={{ color: "var(--color-text)" }}>{plan}</span>
                    <span style={{ color: "var(--color-text-muted)" }}>
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: "var(--color-surface-2)" }}
                  >
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: PLAN_COLORS[plan] ?? "var(--color-accent)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
