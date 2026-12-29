/**
 * Error codes shared by the API and the web app.
 *
 * The API returns one of these as `error.code` in the response envelope; the
 * web app compares against the same constant, so a code is never spelled twice.
 */

/** A member's password, email or phone can be changed only by that member. */
export const IDENTITY_NOT_EDITABLE = "IDENTITY_NOT_EDITABLE";

/** An inbound webhook arrived unsigned at an endpoint that requires a signature. */
export const SIGNATURE_REQUIRED = "SIGNATURE_REQUIRED";

/** Adding this member adds a paid seat, and the caller has not confirmed the charge. */
export const SEAT_CHARGE_CONFIRMATION_REQUIRED = "SEAT_CHARGE_CONFIRMATION_REQUIRED";

/** The account is the only owner of a company that other people still belong to. */
export const SOLE_OWNER = "SOLE_OWNER";

/** The company still has a subscription that must be cancelled first. */
export const SUBSCRIPTION_ACTIVE = "SUBSCRIPTION_ACTIVE";

/** The invitation link is past its expiry. */
export const INVITE_EXPIRED = "INVITE_EXPIRED";

/** The signed-in account's email is not the one the invitation was sent to. */
export const INVITE_EMAIL_MISMATCH = "INVITE_EMAIL_MISMATCH";

/** The invitation link has already been used. */
export const INVITE_USED = "INVITE_USED";

/** Workspace invite to a new person requires a company administrator when mail is unavailable. */
export const INVITE_NEEDS_ADMIN = "INVITE_NEEDS_ADMIN";

/** The sign-in provider has not verified this email address yet. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

/** The feature is not included in the company's plan. */
export const NOT_AVAILABLE = "NOT_AVAILABLE";

export const LAUNCH_ERROR_CODES = [
  IDENTITY_NOT_EDITABLE,
  SIGNATURE_REQUIRED,
  SEAT_CHARGE_CONFIRMATION_REQUIRED,
  SOLE_OWNER,
  SUBSCRIPTION_ACTIVE,
  INVITE_EXPIRED,
  INVITE_EMAIL_MISMATCH,
  INVITE_USED,
  INVITE_NEEDS_ADMIN,
  EMAIL_NOT_VERIFIED,
  NOT_AVAILABLE,
] as const;

export type LaunchErrorCode = (typeof LAUNCH_ERROR_CODES)[number];

// ─── Pages: the version-checked save (spec 079) ──────────────────────────────

/** `PUT /pages/:pageId/document`: the page changed since the version the editor sent; nothing was written. */
export const PAGE_VERSION_CONFLICT = "PAGE_VERSION_CONFLICT";

/** `PUT /pages/:pageId/document`: people are editing the page live (or another server holds it); nothing was written. */
export const PAGE_LIVE_SESSION = "PAGE_LIVE_SESSION";

/**
 * HTTP 503. A block write is in the page's live document, which people see,
 * but could not be stored yet; it will be. Do not send it again (R-D15).
 */
export const PAGE_WRITE_PENDING = "PAGE_WRITE_PENDING";

/**
 * `PUT /pages/:pageId/document`, HTTP 409: blocks of the body have ids that are
 * rows of another page (`error.details.blockIds`); nothing was written. Give
 * those blocks new ids and save again (R-D16).
 */
export const BLOCK_ID_TAKEN = "BLOCK_ID_TAKEN";

// ─── Pages: a tab from before the single-document release (spec 079 T106) ────

/**
 * The request header the web client sends on every API request to say it
 * reads and writes the page format of spec 079 (one document per page).
 * A browser tab still running the previous web code does not send it.
 */
export const PAGE_FORMAT_HEADER = "x-tellzm-page-format";

/** The value of `PAGE_FORMAT_HEADER` for the page format of spec 079. */
export const PAGE_FORMAT = "doc-1";

/**
 * HTTP 409. A signed-in browser that does not declare the current page format
 * (`PAGE_FORMAT_HEADER`) asked to write a page's blocks; nothing was written.
 * The tab runs web code from before the release and must be reloaded.
 */
export const PAGE_CLIENT_OUTDATED = "PAGE_CLIENT_OUTDATED";

// ─── Who sees which project (spec 086) ───────────────────────────────────────

/** The change would close projects to people; `details` is an `AccessLoss`. Send it again with `confirmAccessLoss`. */
export const ACCESS_LOSS = "ACCESS_LOSS";

/** Leaving the company ends memberships in its workspaces; `details` is a `LeavesWorkspaces`. Send it again with `confirmWorkspaces`. */
export const LEAVES_WORKSPACES = "LEAVES_WORKSPACES";

/** The person cannot be given this task: no active member, or a role that shows no projects. */
export const ASSIGNEE_CANNOT_SEE = "ASSIGNEE_CANNOT_SEE";

/** The person cannot watch this task because it is closed to them. */
export const CANNOT_SEE_TASK = "CANNOT_SEE_TASK";
