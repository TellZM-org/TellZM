import { z } from "zod";

export const AdminUpdateUserSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  isSystemAdmin: z.boolean().optional(),
});

export type AdminUpdateUserInput = z.infer<typeof AdminUpdateUserSchema>;

export type AdminUserDTO = {
  id: string;
  clerkId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  isSystemAdmin: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { memberships: number; createdTasks: number };
};

export const AdminUpdateWorkspaceSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  stripeId: z.string().nullable().optional(),
});

export type AdminUpdateWorkspaceInput = z.infer<typeof AdminUpdateWorkspaceSchema>;

export type AdminWorkspaceDTO = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  stripeId: string | null;
  createdAt: string;
  updatedAt: string;
  _count: { members: number; projects: number; workflows: number; integrations: number };
};

export const UpdateSystemSettingsSchema = z.object({
  key: z.string().min(1).max(100),
  value: z.unknown().optional(),
});

export type UpdateSystemSettingsInput = z.infer<typeof UpdateSystemSettingsSchema>;

export type SystemSettingDTO = {
  key: string;
  value: unknown;
  updatedAt: string;
  updatedBy: string | null;
};

// ─── Legal versions (spec 078 T134, research R33) ────────────
// Publishing a new terms/privacy version records it under the `legal_versions`
// key of SystemSettings and schedules a policy-change notice: a daily
// maintenance duty sends a `legal.policy_update` notification (in-app + email)
// to company owners when the effective date enters the 14-day notice window,
// so owners are always told at least the notice period the legal documents
// state.

export const LEGAL_DOC_TYPES = ["terms", "privacy"] as const;
export type LegalDocType = (typeof LEGAL_DOC_TYPES)[number];

export const PublishLegalVersionSchema = z.object({
  docType: z.enum(LEGAL_DOC_TYPES),
  version: z.string().trim().min(1).max(100),
  effectiveAt: z.string().datetime(),
  summary: z.string().trim().max(1000).optional(),
});
export type PublishLegalVersionInput = z.infer<typeof PublishLegalVersionSchema>;

/** One published version of one legal document, as stored in SystemSettings. */
export type LegalVersionEntry = {
  docType: LegalDocType;
  version: string;
  effectiveAt: string;
  publishedAt: string;
  publishedBy: string;
  summary: string | null;
  /** Set when the 14-day policy-change notice has been sent; null until then. */
  noticeSentAt: string | null;
};

/** The `legal_versions` SystemSettings value: one entry per document type. */
export type LegalVersionsSetting = Partial<Record<LegalDocType, LegalVersionEntry>>;

export type AdminStatsDTO = {
  totalUsers: number;
  activeUsers: number;
  totalWorkspaces: number;
  workspacesByPlan: Record<string, number>;
  totalProjects: number;
  totalTasks: number;
  recentSignups: number;
};

// User archival (admin) — reassign a departing user's live responsibilities
// category by category, then archive. Never deletes.
//
// CATEGORY_KEYS is the single source of truth for the category enum, shared
// by the request schema below (server-side validation) and by the response
// types further down (Holdings / CategoryOutcome / ArchiveResult), which the
// web app also imports from here. These used to be mirrored by hand on the
// client — that drifted once already (a field rename shipped on the API
// side while the client's hand-copied type still had the old name, and it
// compiled clean because nothing forced the two to agree). Sharing one
// definition through this package removes that class of bug: a category
// added or renamed here fails the build on both sides instead of silently
// rendering `undefined` in the UI.
export const CATEGORY_KEYS = [
  "tasks",
  "pages",
  "diagrams",
  "projects",
  "teams",
  "processes",
  "routines",
] as const;

export type CategoryKey = (typeof CATEGORY_KEYS)[number];

export const ArchiveUserSchema = z
  .object({
    reassignments: z
      .array(
        z.object({
          category: z.enum(CATEGORY_KEYS),
          toUserId: z.string().min(1),
        }),
      )
      .default([])
      // Two entries for the same category (even to different recipients) would
      // each execute — the second measuring its "before" count after the first
      // already moved things — and the response would carry two outcomes
      // sharing one category key, which a `.find(c => c.category === ...)`
      // consumer would silently misread. Reject up front instead.
      .refine((reassignments) => new Set(reassignments.map((r) => r.category)).size === reassignments.length, {
        message: "Duplicate category in reassignments",
      }),
  })
  // Archiving is admin-triggered and reassignment is not reversible (see the
  // rollout note). Without `.strict()`, a mistyped top-level key (e.g.
  // `reassignment` instead of `reassignments`) is silently stripped by Zod's
  // default object parsing, the request falls through to `{ reassignments:
  // [] }`, and the user is archived with *everything* orphaned — a 200
  // response indistinguishable from a deliberate archive-and-orphan. No
  // other schema in this package uses `.strict()`; that convention is not a
  // reason to accept a silent, irreversible failure mode here.
  .strict();

export type ArchiveUserInput = z.infer<typeof ArchiveUserSchema>;

/** Per-category counts of what a user currently owns/is responsible for. */
export type Holdings = Record<CategoryKey, number>;

export type CategoryOutcome = {
  category: CategoryKey;
  toUserId: string;
  reassigned: number;
  /** Items left with the archived user because the recipient lacks workspace access. */
  skipped: number;
  /**
   * A best-effort hint, not a precise list: names workspaces the archived
   * user was an active member of that the recipient cannot reach. It is
   * derived from membership rows, not from the skipped items themselves, so
   * it can be wrong in both directions — it may name a workspace that holds
   * none of the skipped items, and it omits any workspace where the skipped
   * item's workspaceId has no corresponding membership row for the archived
   * user. Only populated when skipped > 0 (so an empty array always means
   * nothing was skipped), but a non-empty array is not a guarantee that it
   * accounts for every skip.
   */
  workspacesRecipientCannotReach: string[];
};

export type ArchiveResult = {
  userId: string;
  categories: CategoryOutcome[];
  /** Rows actually deactivated by this call, not rows matched — see archiveUser's isActive: true where clause. */
  workspacesDelisted: number;
  /** Same "actually deactivated, not matched" semantics as workspacesDelisted, for CompanyMember. */
  companiesDelisted: number;
};

/**
 * details carried by the 409 SOLE_OWNER refusal of POST /admin/users/:userId/archive
 * (spec 078 phase 8, research R35): archival would strand workspaces and
 * companies that still have other active members without an owner. A pending
 * invitee is not an active member and never blocks or names here.
 */
export type ArchivalSoleOwnerDetails = {
  workspaces: Array<{ workspaceId: string; name: string }>;
  companies: Array<{ companyId: string; name: string }>;
};

/**
 * Response shape for POST /admin/users/:userId/unarchive. Declared here —
 * not hand-mirrored on the client — for the same reason ArchiveResult and
 * CategoryOutcome are: see the comment on CATEGORY_KEYS above for the
 * failure mode this avoids.
 */
export type UnarchiveResult = {
  userId: string;
  workspacesRestored: number;
  companiesRestored: number;
  /**
   * Count of this user's WorkspaceMember + CompanyMember rows that are still
   * isActive: false after the restore ran. A non-zero value can mean either
   * of two things the caller cannot otherwise tell apart: rows an admin
   * deliberately deactivated before archiving (correctly left alone), or
   * rows archived before the archivedAt marker existed (unarchiveUser can
   * only restore marked rows, so these are stuck inactive). Either way, the
   * admin needs to know the user may have fewer live memberships than
   * "restored" implies and may need to re-add some by hand.
   */
  unrestorableMemberships: number;
};

// User archival audit trail — an immutable, append-only record of who
// archived/un-archived whom, and where their work went. actorUserId /
// targetUserId are plain ids (never foreign keys — see UserArchivalAudit's
// schema comment): a cascade must never be able to remove an audit record.
// Identities are snapshotted (email/name copied onto the row) so the record
// stays readable without joins and survives a later rename.

export type ArchivalAuditAction = "ARCHIVE" | "UNARCHIVE";

/** Who performed the action, snapshotted at write time. */
export type ArchivalAuditActor = {
  id: string;
  email: string;
  name: string | null;
};

export type ArchiveAuditDetail = {
  categories: Array<{
    category: CategoryKey;
    toUserId: string;
    toEmail: string;
    reassigned: number;
    skipped: number;
    workspacesRecipientCannotReach: string[];
  }>;
  workspacesDelisted: number;
  companiesDelisted: number;
};

export type UnarchiveAuditDetail = {
  workspacesRestored: number;
  companiesRestored: number;
  unrestorableMemberships: number;
};

export type ArchivalAuditEntry = {
  id: string;
  action: ArchivalAuditAction;
  actorUserId: string;
  actorEmail: string;
  actorName: string | null;
  targetUserId: string;
  targetEmail: string;
  targetName: string | null;
  detail: ArchiveAuditDetail | UnarchiveAuditDetail;
  createdAt: string;
};

/**
 * Response shape of `GET /admin/audit/user-archival`. Exported so the API
 * service and the admin web page share one declaration instead of each
 * hand-mirroring `{ entries, meta }` — this repo has shipped that exact
 * drift (a hand-copied response type going stale relative to the service)
 * more than once.
 */
export type ArchivalAuditListResponse = {
  entries: ArchivalAuditEntry[];
  meta: { total: number; limit: number; offset: number };
};

export const ArchivalAuditQuerySchema = z.object({
  actorUserId: z.string().min(1).optional(),
  targetUserId: z.string().min(1).optional(),
  action: z.enum(["ARCHIVE", "UNARCHIVE"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ArchivalAuditQuery = z.infer<typeof ArchivalAuditQuerySchema>;

// Reassignment recipient picker (feature: reassignment-recipient-picker) —
// scopes candidate recipients to users who share at least one *active*
// workspace membership with the departing user, so picking a recipient can
// never silently reassign zero items (see the service's doc comment for the
// isActive rationale).

export type WorkspaceRef = { id: string; name: string; slug: string };

export type ReassignmentCandidate = {
  id: string;
  name: string | null;
  email: string;
  /** How many of the departing user's active workspaces this person also belongs to. */
  sharedWorkspaceCount: number;
  /** The departing user's reachable workspaces this candidate is NOT an active
   *  member of. Empty when they cover all of them. */
  missingWorkspaces: WorkspaceRef[];
};

export type ReassignmentCandidatesResponse = {
  candidates: ReassignmentCandidate[];
  /** The departing user's total active workspace count — what makes the per-candidate
   *  count meaningful. "3" alone says nothing; "3 of 4" says a quarter will not move. */
  departingUserWorkspaceCount: number;
  /** The departing user's reachable workspaces. Needed when the search returns
   *  nobody: there is no candidate to hang the guidance on, but the admin still
   *  needs to know which workspaces are in play.
   *  Invariant: departingUserWorkspaceCount === departingUserWorkspaces.length. */
  departingUserWorkspaces: WorkspaceRef[];
};

export const ReassignmentCandidatesQuerySchema = z.object({
  search: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ReassignmentCandidatesQuery = z.infer<typeof ReassignmentCandidatesQuerySchema>;
