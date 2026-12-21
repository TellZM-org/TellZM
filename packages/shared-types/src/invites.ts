/**
 * Invites (spec 078 T143, contracts/api-changes.md — the three
 * `/invites/:token` rows, data-model.md "Migration C" invite states).
 *
 * The invite token itself never leaves the email link: only its SHA-256
 * hash is stored. These types describe what a caller may see — the masked
 * email is all an anonymous lookup learns about the invitee.
 */
import { z } from "zod";

export const InviteTypeSchema = z.enum(["workspace", "company"]);
export type InviteType = z.output<typeof InviteTypeSchema>;

/**
 * GET /invites/:token — the anonymous lookup response. `email` is MASKED
 * (first character, then `***`, then `@domain`); `inviterName` is null
 * until invites record who sent them (no invitedBy column today).
 */
export const InviteLookupSchema = z.object({
  inviteType: InviteTypeSchema,
  name: z.string(),
  inviterName: z.string().nullable(),
  email: z.string(),
  expiresAt: z.string(),
});
export type InviteLookup = z.output<typeof InviteLookupSchema>;

/** POST /invites/:token/decline — the success payload. */
export const InviteActionResultSchema = z.object({
  ok: z.literal(true),
  inviteType: InviteTypeSchema,
});
export type InviteActionResult = z.output<typeof InviteActionResultSchema>;

/**
 * POST /invites/:token/accept — the success payload. `slug` is the slug of
 * the workspace or company the caller has just joined, so the page can open
 * it. Only a signed-in person who accepted gets it; the anonymous lookup
 * never does.
 */
export const InviteAcceptResultSchema = InviteActionResultSchema.extend({
  slug: z.string(),
});
export type InviteAcceptResult = z.output<typeof InviteAcceptResultSchema>;
