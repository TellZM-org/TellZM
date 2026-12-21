import type { Product } from "../edition-types/product";

/** Browser confirm text when an owner or admin removes someone from the company. */
export function companyMemberRemoveConfirmMessage(displayName: string, edition: Product): string {
  if (edition.severalCompanies) {
    return `Remove ${displayName}?`;
  }
  return (
    `Remove ${displayName}? They are archived: they can no longer sign in and their open sessions end. ` +
    "An administrator can restore them later."
  );
}