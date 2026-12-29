import { z } from "zod";
import { ConfirmAccessLossSchema } from "./project-access.js";
import { storedFileAddressSchema } from "./file-url.js";

// Company parent entity. A Company owns one or more Workspaces and groups
// users via CompanyMember rows. Cross-tenant "agency" access is implemented
// later via CompanyAccessGrant (Phase C / US3).

export type CompanyMemberRole = "OWNER" | "ADMIN" | "MEMBER";

export type CompanyDTO = {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  plan: string;
  createdAt: string;
  updatedAt: string;
  workspaceCount: number;
  memberCount: number;
  /** The calling user's role in this Company, or null if they aren't a member. */
  callerRole: CompanyMemberRole | null;
};

export type CompanyMemberDTO = {
  id: string;
  companyId: string;
  userId: string;
  role: CompanyMemberRole;
  isActive: boolean;
  joinedAt: string;
  /** True while the row is an invite nobody has accepted yet (feature 078). */
  pending: boolean;
  /** ISO date the pending invite stops working; null when not pending or when
   *  the invite predates expiry dates. */
  inviteExpiresAt: string | null;
  user: { id: string; name: string | null; email: string };
};

// ─── Zod schemas ──────────────────────────────────────────────

const SlugSchema = z
  .string()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9-]+$/, "lowercase letters, digits, and hyphens only");

export const CreateCompanySchema = z.object({
  name: z.string().min(1).max(120),
  slug: SlugSchema,
  intent: z.enum(["subscribe"]).optional(),
});
export type CreateCompanyInput = z.output<typeof CreateCompanySchema>;

export const UpdateCompanySchema = z.object({
  name: z.string().min(1).max(120).optional(),
  slug: SlugSchema.optional(),
  logoUrl: storedFileAddressSchema.nullable().optional(),
});
export type UpdateCompanyInput = z.output<typeof UpdateCompanySchema>;

const CompanyMemberRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);

/**
 * Body of POST /companies/:companyId/members (spec 078 T238): adding an
 * existing account is an INVITE — the person accepts before joining.
 * confirmSeatCharge (feature 078 / T229) confirms the added seat cost the
 * same way the invite route does.
 */
export const AddCompanyMemberSchema = z.object({
  userId: z.string().min(1),
  role: CompanyMemberRoleSchema.default("MEMBER"),
  confirmSeatCharge: z.boolean().optional(),
});
export type AddCompanyMemberInput = z.output<typeof AddCompanyMemberSchema>;

/** `error.details` of a 409 `LEAVES_WORKSPACES`, and of `LAST_OWNER`: the workspaces that somebody leaves with the company. */
export type LeavesWorkspaces = {
  /** `becomesYours`: the person is its only owner, and the owner of the company who removes them becomes the owner. */
  workspaces: { id: string; name: string; becomesYours?: true }[];
  /** Repeated as `confirmWorkspaces`, so that exactly the list that was shown is what happens. */
  fingerprint: string;
};

/** Confirms that somebody leaves a company: in the body, for DELETE in the query. */
export const ConfirmLeavingSchema = ConfirmAccessLossSchema.extend({
  confirmWorkspaces: z.string().min(1).max(128).optional(),
});
export type ConfirmLeavingInput = z.output<typeof ConfirmLeavingSchema>;

export const UpdateCompanyMemberSchema = z.object({
  role: CompanyMemberRoleSchema.optional(),
  isActive: z.boolean().optional(),
}).merge(ConfirmLeavingSchema);
export type UpdateCompanyMemberInput = z.output<typeof UpdateCompanyMemberSchema>;

/**
 * Body of POST /companies/:companyId/invite. confirmSeatCharge (feature 078):
 * when the invite adds a billable seat to a company with a live subscription,
 * the API refuses with SEAT_CHARGE_CONFIRMATION_REQUIRED unless the caller
 * confirms the shown cost with this flag.
 */
export const CompanyInviteSchema = z.object({
  email: z.string().email(),
  role: CompanyMemberRoleSchema.optional().default("MEMBER"),
  confirmSeatCharge: z.boolean().optional(),
});
export type CompanyInviteInput = z.output<typeof CompanyInviteSchema>;

// ─── Cross-tenant access grants (feature: agencies) ────────────────────

/**
 * Non-empty Map<agencyRoleId, workspaceRoleId>. Service layer also runs a
 * referential check that each agencyRoleId is a WorkspaceRole owned by the
 * agency Company's workspaces and each workspaceRoleId is owned by this
 * grant's workspace (see spec §10.1).
 */
export const CompanyAccessGrantRoleMappingsSchema = z
  .record(z.string().min(1), z.string().min(1))
  .refine((m) => Object.keys(m).length > 0, { message: "roleMappings must be non-empty" });

export const CreateGrantSchema = z.object({
  agencyCompanyId: z.string().min(1),
  workspaceId: z.string().min(1),
  roleMappings: CompanyAccessGrantRoleMappingsSchema,
});
export type CreateGrantInput = z.output<typeof CreateGrantSchema>;

export const UpdateGrantSchema = z.object({
  roleMappings: CompanyAccessGrantRoleMappingsSchema,
});
export type UpdateGrantInput = z.output<typeof UpdateGrantSchema>;

export type CompanyAccessGrantDTO = {
  id: string;
  clientCompanyId: string;
  agencyCompanyId: string;
  workspaceId: string;
  roleMappings: Record<string, string>;
  createdAt: string;
  revokedAt: string | null;
};
