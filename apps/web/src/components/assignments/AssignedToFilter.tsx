"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Filter } from "lucide-react";
import type { CompanyDTO } from "@axon/shared-types";
import { useMyCompanies } from "../../hooks/useCompanies";

// URL-param filter chip. Adds/removes `assignedTo` on the current URL.
// Values:
//   ""      — All
//   "none"  — Unassigned only
//   "mine"  — assigned to one of the caller's Companies
//   <id>    — assigned to that specific Company
export function AssignedToFilter() {
  const params = useSearchParams();
  const router = useRouter();
  const current = params?.get("assignedTo") ?? "";
  const { data: companies = [] } = useMyCompanies();

  function setFilter(value: string) {
    const next = new URLSearchParams(params ?? undefined);
    if (value) next.set("assignedTo", value);
    else next.delete("assignedTo");
    router.replace(`?${next.toString()}`);
  }

  return (
    <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-2 text-xs text-text-muted">
      <Filter size={12} />
      <span>Assigned to:</span>
      <select
        value={current}
        onChange={(e) => setFilter(e.target.value)}
        className="bg-transparent border-none text-text"
      >
        <option value="">All</option>
        <option value="none">Unassigned</option>
        <option value="mine">Mine</option>
        {companies.map((c: CompanyDTO) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
