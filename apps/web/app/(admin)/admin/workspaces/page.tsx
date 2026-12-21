"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Search, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../../../../src/lib/api-client";
import { product } from "@edition/product";

type Workspace = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  stripeId: string | null;
  createdAt: string;
  _count: {
    members: number;
    projects: number;
    workflows: number;
    integrations: number;
  };
};

type Meta = { total: number; limit: number; offset: number };

const PLANS = ["FREE", "STARTER", "PRO", "ENTERPRISE"] as const;
const LIMIT = 50;
const COL_COUNT = product.plans ? 6 : 5;

function planBadgeClasses(plan: string): string {
  switch (plan) {
    case "STARTER":
      return "bg-info/10 text-info";
    case "PRO":
      return "bg-accent/10 text-accent";
    case "ENTERPRISE":
      return "bg-success/10 text-success";
    default:
      return "bg-surface-2 text-text-muted";
  }
}

export default function AdminWorkspacesPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [meta, setMeta] = useState<Meta>({ total: 0, limit: LIMIT, offset: 0 });
  const [search, setSearch] = useState("");
  const [planFilter, setPlanFilter] = useState<string>("ALL");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  const fetchWorkspaces = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (planFilter !== "ALL") params.set("plan", planFilter);
      params.set("limit", String(LIMIT));
      params.set("offset", String(offset));

      const data = await api.get<{ workspaces: Workspace[]; meta: Meta }>(
        `/admin/workspaces?${params.toString()}`
      );
      setWorkspaces(data.workspaces);
      setMeta(data.meta);
    } catch {
      // silently handle — could add toast later
    } finally {
      setLoading(false);
    }
  }, [search, planFilter, offset]);

  useEffect(() => {
    fetchWorkspaces();
  }, [fetchWorkspaces]);

  // Reset offset when search/filter changes
  useEffect(() => {
    setOffset(0);
  }, [search, planFilter]);

  const totalPages = Math.max(1, Math.ceil(meta.total / LIMIT));
  const currentPage = Math.floor(offset / LIMIT) + 1;

  return (
    <div className="p-8 max-w-[1200px]">
      <h1 className="text-xl font-semibold text-text mb-1">Workspaces</h1>
      <p className="text-sm text-text-muted mb-6">
        Manage all workspaces across the platform.
      </p>

      {/* Filters */}
      <div className="flex items-center gap-3 mb-4">
        <div className="relative flex-1 max-w-sm">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
          <input
            type="text"
            placeholder="Search by name or slug..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm rounded-md bg-surface border border-border text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>
        {product.plans && (
          <select
            value={planFilter}
            onChange={(e) => setPlanFilter(e.target.value)}
            className="px-3 py-2 text-sm rounded-md bg-surface border border-border text-text focus:outline-none focus:border-accent"
          >
            <option value="ALL">All Plans</option>
            {PLANS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Table */}
      <div className="border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2 text-text-muted text-left">
              <th className="px-4 py-3 font-medium">Workspace</th>
              {product.plans && <th className="px-4 py-3 font-medium">Plan</th>}
              <th className="px-4 py-3 font-medium text-right">Members</th>
              <th className="px-4 py-3 font-medium text-right">Projects</th>
              <th className="px-4 py-3 font-medium text-right">Workflows</th>
              <th className="px-4 py-3 font-medium">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {loading && workspaces.length === 0 ? (
              <tr>
                <td colSpan={COL_COUNT} className="px-4 py-12 text-center text-text-muted">
                  Loading...
                </td>
              </tr>
            ) : workspaces.length === 0 ? (
              <tr>
                <td colSpan={COL_COUNT} className="px-4 py-12 text-center text-text-muted">
                  No workspaces found.
                </td>
              </tr>
            ) : (
              workspaces.map((ws) => (
                <tr key={ws.id} className="hover:bg-surface-2/50 transition-colors">
                  <td className="px-4 py-3">
                    <div className="font-medium text-text">{ws.name}</div>
                    <div className="text-xs text-text-muted">{ws.slug}</div>
                  </td>
                  {product.plans && (
                    <td className="px-4 py-3">
                      <Link
                        href="/admin/billing"
                        className={`inline-block px-2 py-1 text-xs font-medium rounded-md no-underline hover:opacity-90 focus:outline-none focus:ring-1 focus:ring-accent ${planBadgeClasses(ws.plan)}`}
                        title="Effective plan from company billing — manage in Billing"
                      >
                        {ws.plan}
                      </Link>
                    </td>
                  )}
                  <td className="px-4 py-3 text-right text-text-muted">
                    {ws._count.members}
                  </td>
                  <td className="px-4 py-3 text-right text-text-muted">
                    {ws._count.projects}
                  </td>
                  <td className="px-4 py-3 text-right text-text-muted">
                    {ws._count.workflows}
                  </td>
                  <td className="px-4 py-3 text-text-muted">
                    {new Date(ws.createdAt).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between mt-4">
        <span className="text-sm text-text-muted">
          {meta.total} workspace{meta.total !== 1 ? "s" : ""} total
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setOffset(Math.max(0, offset - LIMIT))}
            disabled={offset === 0}
            className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <ChevronLeft size={16} />
          </button>
          <span className="text-sm text-text-muted">
            Page {currentPage} of {totalPages}
          </span>
          <button
            onClick={() => setOffset(offset + LIMIT)}
            disabled={offset + LIMIT >= meta.total}
            className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
