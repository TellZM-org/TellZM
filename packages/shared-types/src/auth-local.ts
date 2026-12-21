import { z } from "zod";

const emailField = z.string().trim().min(1).max(254).email();
const passwordField = z.string().min(1).max(1024);

export const AuthSignInBodySchema = z
  .object({
    email: emailField,
    password: passwordField,
  })
  .strict();
export type AuthSignInBody = z.output<typeof AuthSignInBodySchema>;

export const AuthSecondFactorBodySchema = z
  .object({
    challenge: z.string().min(1).max(4096),
    code: z.string().min(1).max(128),
  })
  .strict();
export type AuthSecondFactorBody = z.output<typeof AuthSecondFactorBodySchema>;

/** Either the cookie was set, or a second step is needed. */
export type AuthSignInResponse = { signedIn: true } | { secondFactor: true; challenge: string };

export type AuthTokenResponse = { token: string; expiresAt: string };

export const AuthPasswordChangeBodySchema = z
  .object({
    current: passwordField,
    next: passwordField,
  })
  .strict();
export type AuthPasswordChangeBody = z.output<typeof AuthPasswordChangeBodySchema>;

export const AuthPasswordForgotBodySchema = z
  .object({
    email: emailField,
  })
  .strict();
export type AuthPasswordForgotBody = z.output<typeof AuthPasswordForgotBodySchema>;

export const AuthPasswordResetBodySchema = z
  .object({
    token: z.string().min(1).max(256),
    next: passwordField,
  })
  .strict();
export type AuthPasswordResetBody = z.output<typeof AuthPasswordResetBodySchema>;

/** The password again, before a change to two-step sign-in. */
export const AuthConfirmPasswordBodySchema = z.object({ password: passwordField }).strict();

export const AuthTotpConfirmBodySchema = z.object({ code: z.string().min(1).max(32) }).strict();

export type AuthTotpConfirmResponse = { recoveryCodes: string[] };

export type AuthTotpStartResponse = { secretBase32: string; otpauthUri: string };

/** `required`: a company of this person asks everyone for two-step sign-in. */
export type AuthTwoStepStatusResponse = { enabled: boolean; required: boolean; recoveryCodesLeft: number };

export type AuthRecoveryCodesResponse = { recoveryCodes: string[] };

export type AuthSessionItem = {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  secondFactorAt: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  current: boolean;
};

export type AuthSessionsResponse = { sessions: AuthSessionItem[] };

const displayNameField = z.string().trim().min(1).max(200);

export const AuthSetupBodySchema = z
  .object({
    code: z.string().min(1).max(256),
    name: displayNameField,
    email: emailField,
    password: passwordField,
    companyName: displayNameField,
    workspaceName: displayNameField,
  })
  .strict();
export type AuthSetupBody = z.output<typeof AuthSetupBodySchema>;

/** `slug`: of the first workspace, its address in the app. */
export type AuthSetupResponse = { signedIn: true; slug: string };

export const SETUP_CODE_INVALID = "SETUP_CODE_INVALID";

export const AuthAcceptInviteWithPasswordBodySchema = z
  .object({
    name: displayNameField,
    password: passwordField,
  })
  .strict();
export type AuthAcceptInviteWithPasswordBody = z.output<typeof AuthAcceptInviteWithPasswordBodySchema>;

export type AuthAcceptInviteWithPasswordResponse = {
  signedIn: true;
  inviteType: "workspace" | "company";
  slug: string;
};

/** The invitation was sent to someone who already has an account — sign in and accept instead. */
export const INVITE_ACCOUNT_EXISTS = "INVITE_ACCOUNT_EXISTS";

/** A session cookie names another person; the link must not claim the invite for them. */
export const INVITE_SIGNED_IN_AS_OTHER = "INVITE_SIGNED_IN_AS_OTHER";

export type AuthAdminResetPasswordLinkResponse = { resetUrl: string };

export const AuthTwoStepRequirementBodySchema = z.object({ required: z.boolean() }).strict();
export type AuthTwoStepRequirementBody = z.output<typeof AuthTwoStepRequirementBodySchema>;

export type AuthTwoStepRequirementResponse = { required: boolean };

/** What the members page needs to offer an admin only the actions that would work. */
export type CompanySignInSettingsResponse = {
  twoStepRequired: boolean;
  /** `hasPassword` is false while an invitation is open. */
  members: Array<{ userId: string; hasPassword: boolean; twoStep: boolean }>;
};

/** An admin who is not an owner cannot reset an owner's password or two-step. */
export const AUTH_ADMIN_CANNOT_ACT_ON_OWNER = "AUTH_ADMIN_CANNOT_ACT_ON_OWNER";

/** Password and two-step resets go through the account page, not these admin actions. */
export const AUTH_ADMIN_SELF_ACTION = "AUTH_ADMIN_SELF_ACTION";

/** A pending invitee has no password to reset. */
export const AUTH_ADMIN_TARGET_PENDING = "AUTH_ADMIN_TARGET_PENDING";

/** Turn two-step on for everyone only after the admin has it on themselves. */
export const AUTH_ADMIN_REQUIRE_TWO_STEP = "AUTH_ADMIN_REQUIRE_TWO_STEP";
