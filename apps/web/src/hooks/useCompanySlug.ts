"use client";

import { usePathname } from "next/navigation";
import { useMyCompanies } from "./useCompanies";
import { useActiveCompany } from "./useActiveCompany";
import { useWorkspaces } from "./useWorkspace";
import { resolveCompanySlug } from "../lib/route-segments";

// Returns the Company slug that should prefix workspace-rooted links.
// The rule lives in resolveCompanySlug (lib/route-segments): the prefix in
// the address, else the Company that owns the routed workspace, else the
// active Company. "" means "build legacy /<workspace>/... links".
//
// usePathname() returns the original (pre-rewrite) URL on both SSR and
// client in Next.js, so the value is consistent across hydration when the
// underlying queries have the same data on both sides. Since the queries
// hydrate empty on SSR and empty initially on client, the first render
// returns the same value on both — no mismatch. Once the lists populate, the
// component re-renders with the resolved value.
export function useCompanySlug(): string {
  const pathname = usePathname() ?? "";
  const { data: companies = [] } = useMyCompanies();
  const { data: workspaces } = useWorkspaces();
  const { active } = useActiveCompany();

  return resolveCompanySlug({
    pathname,
    workspaces,
    companies,
    activeCompanySlug: active?.slug ?? "",
  });
}
