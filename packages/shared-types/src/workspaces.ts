import { z } from "zod";
import { updateOf } from "./update-of.js";
import { storedFileAddressSchema } from "./file-url.js";

export const CreateWorkspaceSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(50).optional(),
  /** The Company the new workspace belongs to (the switcher's active company).
   *  The caller must be an active member of it; omitted → the user's primary
   *  Company (auto-created if none). */
  companyId: z.string().min(1).optional(),
  logoUrl: storedFileAddressSchema.optional(),
  /** IANA zone. Date-relative filters resolve "today" against it, so leaving it
   *  at the default silently computes days in a zone the team does not keep. */
  timezone: z.string().min(1).max(64).optional(),
});

export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

// H4 (hotfix 078): `companyId` is deliberately omitted — re-parenting a
// workspace goes through the workspace-move route's own checks, never the
// ordinary update route.
export const UpdateWorkspaceSchema = updateOf(CreateWorkspaceSchema.omit({ companyId: true }));

export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceSchema>;

/**
 * Body of PATCH /workspaces/:workspaceId/members/:userId/profile. Strict so
 * unknown keys are rejected. The schema pins the keys and types only; the
 * service checks the email's shape for a pending invitee. Identity
 * fields (email / phone / password) of a non-placeholder member are refused
 * by the service with IDENTITY_NOT_EDITABLE.
 */
export const MemberProfilePatchSchema = z
  .object({
    name: z.string().max(200).optional(),
    email: z.string().max(254).optional(),
    phone: z.string().max(32).nullable().optional(),
    password: z.string().max(128).optional(),
  })
  .strict();

export type MemberProfilePatchInput = z.infer<typeof MemberProfilePatchSchema>;

/**
 * Body of POST /workspaces/:workspaceId/invite. confirmSeatCharge (feature
 * 078): when the invite adds a billable seat to a company with a live
 * subscription, the API refuses with SEAT_CHARGE_CONFIRMATION_REQUIRED unless
 * the caller confirms the shown cost with this flag. projectIds (spec 086): the
 * projects a guest will see once they accept.
 */
export const WorkspaceInviteSchema = z
  .object({
    email: z.string().email(),
    role: z.enum(["MEMBER", "ADMIN", "GUEST"]).optional().default("MEMBER"),
    projectIds: z.array(z.string().min(1)).max(200).optional(),
    confirmSeatCharge: z.boolean().optional(),
  })
  .refine((invite) => invite.projectIds === undefined || invite.role === "GUEST", {
    path: ["projectIds"],
    message: "Only the invitation of a guest names projects",
  });

export type WorkspaceInviteInput = z.output<typeof WorkspaceInviteSchema>;

/**
 * Body of POST /workspaces/:workspaceId/members/:memberId/reactivate.
 * confirmSeatCharge (feature 078 / T229): reactivating a member adds a
 * billable seat; the API refuses with SEAT_CHARGE_CONFIRMATION_REQUIRED
 * unless the caller confirms the shown cost with this flag.
 */
export const ReactivateMemberSchema = z.object({
  confirmSeatCharge: z.boolean().optional(),
});

export type ReactivateMemberInput = z.output<typeof ReactivateMemberSchema>;

/**
 * Body of POST /workspaces/:workspaceId/transfer-ownership (spec 078 phase 8,
 * research R35). The signed-in owner names the member who becomes OWNER; the
 * current owner becomes ADMIN in the same transaction.
 */
export const TransferWorkspaceOwnershipSchema = z.object({
  userId: z.string().min(1),
});

export type TransferWorkspaceOwnershipInput = z.output<typeof TransferWorkspaceOwnershipSchema>;

/**
 * Body of PATCH /workspaces/:workspaceId/members/:memberId/role. Another role than Guest makes a guest a member, which
 * adds a billable seat: the API asks for confirmSeatCharge as it does for an invitation (spec 086).
 */
export const AssignMemberRoleSchema = z.object({
  roleId: z.string().min(1),
  confirmSeatCharge: z.boolean().optional(),
});

export type AssignMemberRoleInput = z.output<typeof AssignMemberRoleSchema>;

export type WorkspaceDTO = {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  plan: string;
  /** IANA zone the workspace keeps its days in. Date-relative filters resolve
   *  "today" and "overdue" against this, so every member sees the same day
   *  boundaries and a shared filtered link means the same thing for all of
   *  them. Defaults to "UTC" until an admin sets it. */
  timezone: string;
  createdAt: string;
  updatedAt: string;
};

export type MemberDTO = {
  id: string;
  userId: string;
  role: string;
  joinedAt: string;
  user: {
    id: string;
    name: string | null;
    /** Empty for a guest who looks at somebody else (spec 086). */
    email: string;
    avatarUrl: string | null;
  };
  /** Of an open invitation: the chosen projects the asker can open, and the number of the others. */
  inviteProjects?: { id: string; name: string }[];
  inviteProjectsClosed?: number;
};
