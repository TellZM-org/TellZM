"use client";

import { useCallback, useMemo } from "react";
import type { CompanyDTO } from "@axon/shared-types";
import { useMyCompanies } from "./useCompanies";
import { useUserPreference, useSetUserPreference } from "./useUserPreference";

const PREF_KEY = "active.companyId";

export function useActiveCompany() {
  const { data: companies = [], isLoading: companiesLoading } = useMyCompanies();
  const { data: pref, isLoading: prefLoading } = useUserPreference<string>(PREF_KEY);
  const setPref = useSetUserPreference();

  // Resolve the active Company: prefer the persisted preference, else the
  // first Company (membership order from the API). If the persisted id
  // points to a Company the user no longer has access to, fall back to the
  // first one rather than holding a stale reference.
  const active = useMemo<CompanyDTO | null>(() => {
    if (!companies.length) return null;
    if (pref) {
      const match = companies.find((c) => c.id === pref);
      if (match) return match;
    }
    return companies[0] ?? null;
  }, [companies, pref]);

  const setActive = useCallback(
    (companyId: string) => {
      setPref.mutate({ key: PREF_KEY, value: companyId });
    },
    [setPref],
  );

  return {
    companies,
    active,
    setActive,
    isLoading: companiesLoading || prefLoading,
  };
}
