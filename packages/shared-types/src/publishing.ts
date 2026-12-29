import { z } from "zod";
import { storedFileAddressSchema } from "./file-url.js";

// ─── Published Page ─────────────────────────────────────────

/**
 * What the publish screen shows for one publication (spec 078 T215): `active`
 * is live, `expired` is past its expiry, `draft` is switched off (isActive false).
 */
export type PublishedPageStatus = "active" | "expired" | "draft";

export type PublishedPageDTO = {
  id: string;
  pageId: string;
  workspaceId: string;
  /** Title of the published page, as the publish screen shows it. */
  pageTitle: string;
  status: PublishedPageStatus;
  slug: string;
  mode: "live" | "snapshot";
  snapshotBlocks: unknown[] | null;
  snapshotAt: string | null;
  hasPassword: boolean;
  expiresAt: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  socialImageUrl: string | null;
  denyIndexing: boolean;
  watermark: string | null;
  customDomainId: string | null;
  isActive: boolean;
  publishedById: string;
  createdAt: string;
  updatedAt: string;
};

/**
 * What an ANONYMOUS reader of a published page receives (spec 078 T069,
 * GET/POST /public/:workspaceSlug/:pageSlug): only reader-facing fields —
 * no internal ids (id/pageId/workspaceId/publishedById/customDomainId), no
 * snapshotBlocks duplicate, no hasPassword/isActive bookkeeping. The
 * signed-in management routes keep returning the full PublishedPageDTO.
 */
export type PublicPublishedPageDTO = {
  slug: string;
  mode: "live" | "snapshot";
  pageTitle: string;
  blocks: unknown[];
  seoTitle: string | null;
  seoDescription: string | null;
  socialImageUrl: string | null;
  denyIndexing: boolean;
  watermark: string | null;
  snapshotAt: string | null;
  expiresAt: string | null;
};

export const CreatePublishedPageSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200).optional(),
  mode: z.enum(["live", "snapshot"]).default("live"),
  password: z.string().min(4).max(128).optional(),
  expiresAt: z.string().datetime().optional(),
  seoTitle: z.string().max(200).optional(),
  seoDescription: z.string().max(500).optional(),
  socialImageUrl: storedFileAddressSchema.optional(),
  denyIndexing: z.boolean().optional(),
  watermark: z.string().max(200).optional(),
  customDomainId: z.string().optional(),
});
export type CreatePublishedPageInput = z.infer<typeof CreatePublishedPageSchema>;

export const UpdatePublishedPageSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200).optional(),
  mode: z.enum(["live", "snapshot"]).optional(),
  password: z.string().min(4).max(128).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  seoTitle: z.string().max(200).nullable().optional(),
  seoDescription: z.string().max(500).nullable().optional(),
  socialImageUrl: storedFileAddressSchema.nullable().optional(),
  denyIndexing: z.boolean().optional(),
  watermark: z.string().max(200).nullable().optional(),
  customDomainId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});
export type UpdatePublishedPageInput = z.infer<typeof UpdatePublishedPageSchema>;

// ─── Public Domain ──────────────────────────────────────────

const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * A registrable domain name a customer may attach to a published page
 * (spec 078 T168). Normalises to lower-case and strips trailing dot(s);
 * rejects what DNS could never serve a TXT record for: single-label names,
 * IP addresses, localhost, the .internal TLD and wildcards. Kept in
 * shared-types so the web form and the API refuse the same input.
 */
export const PublicDomainNameSchema = z
  .string()
  .transform((raw) => raw.trim().toLowerCase().replace(/\.+$/, ""))
  .refine((v) => v.length > 0 && v.length <= 253, {
    message: "Domain must be between 1 and 253 characters",
  })
  .refine((v) => v.includes(".") && !v.startsWith("."), {
    message: "Domain must have at least two labels",
  })
  .refine((v) => !v.includes("*") && !v.includes(" ") && !v.includes(":"), {
    message: "Domain must not contain wildcards, spaces or colons",
  })
  .refine((v) => !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v), {
    message: "Domain must not be an IP address",
  })
  .refine((v) => v !== "localhost" && !v.endsWith(".localhost"), {
    message: "localhost is not a registrable domain",
  })
  .refine((v) => !v.endsWith(".internal"), {
    message: ".internal is not a registrable domain",
  })
  .refine(
    (v) => v.split(".").every((label) => label.length > 0 && label.length <= 63 && DOMAIN_LABEL_RE.test(label)),
    { message: "Domain labels must be alphanumerics and hyphens" },
  )
  .refine((v) => !/^\d+$/.test(v.split(".").pop() ?? ""), {
    message: "Domain must not end in a numeric label",
  });

export type PublicDomainName = z.infer<typeof PublicDomainNameSchema>;

export type PublicDomainDTO = {
  id: string;
  workspaceId: string;
  domain: string;
  verified: boolean;
  verificationToken: string;
  tlsCertExpiry: string | null;
  createdAt: string;
  updatedAt: string;
};

// ─── Guest Portal ───────────────────────────────────────────

export type GuestPortalDTO = {
  id: string;
  workspaceId: string;
  name: string;
  logoUrl: string | null;
  primaryColor: string | null;
  footerText: string | null;
  /** Null when the page is closed to the reader. */
  rootPageId: string | null;
  canComment: boolean;
  canDownload: boolean;
  createdById: string;
  guestCount: number;
  createdAt: string;
  updatedAt: string;
};

export const CreateGuestPortalSchema = z.object({
  name: z.string().min(1).max(200),
  rootPageId: z.string(),
  logoUrl: storedFileAddressSchema.optional(),
  primaryColor: z.string().max(20).optional(),
  footerText: z.string().max(500).optional(),
  canComment: z.boolean().optional(),
  canDownload: z.boolean().optional(),
});
export type CreateGuestPortalInput = z.infer<typeof CreateGuestPortalSchema>;

export type GuestAccountDTO = {
  id: string;
  portalId: string;
  email: string;
  name: string | null;
  status: string;
  invitedById: string;
  lastLoginAt: string | null;
  createdAt: string;
  accessPageIds: string[];
};

export const InviteGuestSchema = z.object({
  email: z.string().email(),
  name: z.string().max(200).optional(),
  pages: z.array(z.string()).min(1),
});
export type InviteGuestInput = z.infer<typeof InviteGuestSchema>;

// ─── Wiki ───────────────────────────────────────────────────

export type WikiDTO = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  /** Null when the page is closed to the reader. */
  homePageId: string | null;
  reviewCadenceDays: number | null;
  createdById: string;
  pageCount: number;
  createdAt: string;
  updatedAt: string;
};

/** Wiki detail from `GET /wikis/:wikiId` — pages use {@link WikiPageDTO.pageTitle}, not `title`. */
export type WikiDetailDTO = WikiDTO & {
  /** Whether the caller may change the wiki: its maker, an owner or an admin (spec 088). */
  mayChange: boolean;
  pages: WikiPageDTO[];
};

export type WikiPageDTO = {
  id: string;
  wikiId: string;
  pageId: string;
  pageTitle: string;
  expertOwnerId: string | null;
  verified: boolean;
  verifiedById: string | null;
  verifiedAt: string | null;
  lastReviewedAt: string | null;
  reviewCadenceOverride: number | null;
  sortOrder: number;
  isStale: boolean;
  createdAt: string;
};

export const CreateWikiSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  homePageId: z.string(),
  reviewCadenceDays: z.number().int().min(1).max(365).optional(),
});
export type CreateWikiInput = z.infer<typeof CreateWikiSchema>;

export const AddWikiPageSchema = z.object({
  pageId: z.string(),
  expertOwnerId: z.string().optional(),
  sortOrder: z.number().int().optional(),
});
export type AddWikiPageInput = z.infer<typeof AddWikiPageSchema>;

export const VerifyWikiPageSchema = z.object({
  wikiPageId: z.string(),
});
export type VerifyWikiPageInput = z.infer<typeof VerifyWikiPageSchema>;

// ─── Page View / Analytics ──────────────────────────────────

export type PageViewDTO = {
  id: string;
  pageId: string;
  workspaceId: string;
  viewerId: string | null;
  isPublic: boolean;
  referrer: string | null;
  searchQuery: string | null;
  duration: number | null;
  scrollDepth: number | null;
  createdAt: string;
};

// ─── Page Pin ───────────────────────────────────────────────

export type PagePinDTO = {
  id: string;
  userId: string;
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  createdAt: string;
};

// ─── Page Export ─────────────────────────────────────────────

export type PageExportJobDTO = {
  id: string;
  pageId: string | null;
  wikiId: string | null;
  workspaceId: string;
  userId: string;
  format: string;
  status: string;
  resultUrl: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
};

export const CreatePageExportSchema = z.object({
  pageId: z.string().optional(),
  wikiId: z.string().optional(),
  format: z.enum(["pdf", "markdown", "html", "docx"]),
});
export type CreatePageExportInput = z.infer<typeof CreatePageExportSchema>;

// ─── Advanced Search ─────────────────────────────────────────

export const AdvancedSearchInputSchema = z.object({
  text: z.string().min(1).max(500),
  filters: z.object({
    property: z.string().optional(),
    contentType: z.string().optional(),
    dateRange: z.object({
      from: z.string().datetime(),
      to: z.string().datetime(),
    }).optional(),
    ownerId: z.string().optional(),
    templateId: z.string().optional(),
  }).optional(),
  operators: z.string().max(500).optional(),
});
export type AdvancedSearchInput = z.infer<typeof AdvancedSearchInputSchema>;

export type AdvancedSearchResult = {
  pageId: string;
  title: string;
  icon: string | null;
  ownerId: string;
  ownerName: string | null;
  excerpt: string;
  rank: number;
  updatedAt: string;
};
