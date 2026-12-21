import { z } from "zod";

// Account closure (spec 078 US4, research R30): accounts are closed by
// anonymising, not deleting. The identity is removed at the identity
// provider, the email becomes a non-routable placeholder, name and avatar
// are cleared, memberships are deactivated, seats are re-synced and the
// personal workspace plus any sole-member company are queued for purge.
// Company deletion (owner-only) soft-deletes the company and its workspaces.

/**
 * Body of DELETE /users/me. The caller types their email to confirm — a
 * mismatched address is refused before anything changes.
 */
export const CloseAccountSchema = z
  .object({
    confirmEmail: z.string().email(),
  })
  .strict();
export type CloseAccountInput = z.output<typeof CloseAccountSchema>;

export type CloseAccountResponse = {
  /** true when this call performed the closure; false when the account was already closed. */
  anonymised: boolean;
};

/** A company blocking closure: the caller is its only owner. */
export type SoleOwnerCompany = {
  companyId: string;
  name: string;
};

/** details carried by the 409 SOLE_OWNER response — the blocking companies. */
export type SoleOwnerDetails = {
  companies: SoleOwnerCompany[];
};

/**
 * Body of DELETE /companies/:companyId. The caller types the company slug to
 * confirm. Refused with SUBSCRIPTION_ACTIVE while a live subscription exists.
 */
export const DeleteCompanySchema = z
  .object({
    confirmSlug: z.string().min(1),
  })
  .strict();
export type DeleteCompanyInput = z.output<typeof DeleteCompanySchema>;

export type DeleteCompanyResponse = {
  deleted: boolean;
};
