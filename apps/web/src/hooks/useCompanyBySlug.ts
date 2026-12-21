"use client";
import { useMyCompanies } from "./useCompanies";

export function useCompanyBySlug(slug: string | undefined) {
  const { data: companies, isLoading } = useMyCompanies();
  const match = companies?.find((c) => c.slug === slug) ?? null;
  return { data: match, isLoading };
}
