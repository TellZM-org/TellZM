import { z } from "zod";

// ─── Funnel & acquisition (spec 078 phase 12, T180–T182, research R42) ──────
//
// First-party measurement: the web captures how a visitor arrived into a
// first-party cookie (AcquisitionCapture), posts an anonymous daily visit
// aggregate (POST /public/visit → FunnelDailyVisit), and sends the cookie's
// values in a request header on authenticated requests until the API has
// stored them once as the `acquisition` user preference. The funnel report
// (GET /admin/funnel) reads the aggregate plus existing rows. No third-party
// tracker is involved and no address, cookie id, user id or user agent is
// stored.

/**
 * Body of POST /public/visit. Shape and hard input bounds only — the
 * normalization (path cut to its first two segments, lower-casing, length
 * caps, safe character set) happens in funnel.service.ts, so an invalid
 * value degrades to "" instead of a 400: the route always answers 204.
 */
export const PublicVisitSchema = z.object({
  path: z.string().min(1).max(512),
  source: z.string().max(200).optional(),
  medium: z.string().max(200).optional(),
  campaign: z.string().max(200).optional(),
});

export type PublicVisitInput = z.infer<typeof PublicVisitSchema>;

/**
 * The acquisition record stored ONCE under UserPreference["acquisition"]
 * (data-model.md) and carried from the cookie to the API in the
 * ACQUISITION_HEADER request header. Raw field bounds only; the same
 * service-side normalization as the visit body applies before storage.
 */
export const AcquisitionRecordSchema = z.object({
  source: z.string().max(200),
  medium: z.string().max(200),
  campaign: z.string().max(200),
  referrer: z.string().max(2048),
  landingPath: z.string().max(512),
  firstSeenAt: z.string().min(1).max(64),
});

export type AcquisitionRecord = z.infer<typeof AcquisitionRecordSchema>;

/**
 * Request header the web attaches to authenticated requests while the
 * cookie's values may still be unstored: `x-tellzm-acquisition`. The value
 * is the URI-encoded JSON of an AcquisitionRecord. The API reads it only on
 * the Clerk (browser) path, only for an account younger than 7 days, and
 * stores it once (create-if-absent) — see funnel.service.ts.
 */
export const ACQUISITION_HEADER = "x-tellzm-acquisition";

/** One funnel cell: an ISO week (Monday, UTC) × an acquisition source. */
export type FunnelWeekRow = {
  /** ISO date (UTC midnight) of the week's Monday. */
  weekStart: string;
  /** Acquisition source, "" = direct / none. */
  source: string;
  visits: number;
  signUps: number;
  firstProjects: number;
  subscriptions: number;
};

/** Response body of GET /admin/funnel?from&to. */
export type FunnelReport = {
  from: string;
  to: string;
  weeks: FunnelWeekRow[];
};
