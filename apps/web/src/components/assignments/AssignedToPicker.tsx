"use client";

import type { CompanyDTO } from "@axon/shared-types";
import { useMyCompanies } from "../../hooks/useCompanies";

type Props = {
  workspaceCompanyId: string | null;
  value: string | null;
  onChange: (next: string | null) => void;
  disabled?: boolean;
};

// Picker that lists Unassigned + the workspace's owner Company. Granted
// agency Companies will join the list in Phase C/US3 when CompanyAccessGrant
// is available — the hook can be extended without changing this component's
// signature.
export function AssignedToPicker({ workspaceCompanyId, value, onChange, disabled }: Props) {
  const { data: companies = [] } = useMyCompanies();
  const owner = workspaceCompanyId
    ? companies.find((c: CompanyDTO) => c.id === workspaceCompanyId)
    : null;

  return (
    <select
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
      className="bg-surface-2 border border-border rounded px-2 py-1 text-sm text-text disabled:opacity-50"
      aria-label="Assigned to company"
    >
      <option value="">Unassigned</option>
      {owner ? <option value={owner.id}>{owner.name}</option> : null}
    </select>
  );
}
