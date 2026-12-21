export type AuthMessages = {
  signInTitle: string;
  emailLabel: string;
  passwordLabel: string;
  signInButton: string;
  forgotLink: string;
  secondFactorTitle: string;
  appCodeLabel: string;
  recoveryCodeLabel: string;
  recoveryLink: string;
  totpLink: string;
  verifyButton: string;
  forgotTitle: string;
  forgotBody: string;
  forgotSubmit: string;
  forgotSuccess: string;
  resetTitle: string;
  newPasswordLabel: string;
  confirmPasswordLabel: string;
  resetSubmit: string;
  resetSuccessNotice: string;
  resetLinkMissingBody: string;
  showPassword: string;
  hidePassword: string;
  signUpTitle: string;
  signUpBody: string;
  signUpLink: string;
  backToSignIn: string;
  fieldRequired: string;
  fieldEmail: string;
  fieldTooLong: string;
  passwordsDiffer: string;
  serverUnreachable: string;
  genericError: string;
  invalidCredentials: string;
  wrongCurrentPassword: string;
  invalidCode: string;
  challengeExpired: string;
  linkInvalid: string;
  passwordRejected: string;
  /** By the reason codes of the API (details.reasons). */
  passwordReasons: Record<string, string>;
  tooManyAttempts: string;
  busy: string;
  tryLater: string;
  /** "Try again in 15 minutes." */
  tryAgainIn: (seconds: number) => string;
  wrongOrigin: string;
  unsupportedMedia: string;
  inviteAccountExists: string;
  inviteSignedInAsOther: string;
};

export const en: AuthMessages = {
  signInTitle: "Sign in",
  emailLabel: "E-mail address",
  passwordLabel: "Password",
  signInButton: "Sign in",
  forgotLink: "Forgot password?",
  secondFactorTitle: "Two-step sign-in",
  appCodeLabel: "Code from your app",
  recoveryCodeLabel: "Recovery code",
  recoveryLink: "Use a recovery code",
  totpLink: "Use the app code",
  verifyButton: "Continue",
  forgotTitle: "Reset your password",
  forgotBody: "Enter your e-mail address to get a link for choosing a new password.",
  forgotSubmit: "Send link",
  forgotSuccess:
    "If there is an account for this address, a link is on its way. No e-mail after a few minutes? Ask an administrator of your company for a reset link: not every installation sends e-mail.",
  resetTitle: "Choose a new password",
  newPasswordLabel: "New password",
  confirmPasswordLabel: "Confirm password",
  resetSubmit: "Update password",
  resetSuccessNotice: "Your password was updated. All sessions were ended: sign in again.",
  resetLinkMissingBody: "This link is not complete. Open it again from the e-mail, or request a new one.",
  showPassword: "Show password",
  hidePassword: "Hide password",
  signUpTitle: "Create an account",
  signUpBody: "You need an invitation from your workspace administrator before you can join.",
  signUpLink: "Back to sign in",
  backToSignIn: "Back to sign in",
  fieldRequired: "This field is required.",
  fieldEmail: "Enter a valid e-mail address.",
  fieldTooLong: "This is too long.",
  passwordsDiffer: "Passwords must match.",
  serverUnreachable: "The server cannot be reached. Check your connection and try again.",
  genericError: "Something went wrong. Try again.",
  invalidCredentials: "The e-mail address or the password is not correct.",
  wrongCurrentPassword: "The password is not correct.",
  invalidCode: "The code is wrong or was already used.",
  challengeExpired: "This step expired. Start sign-in again.",
  linkInvalid: "This link expired or was already used. Request a new one.",
  passwordRejected: "Password not accepted.",
  passwordReasons: {
    too_short: "Use at least 12 characters.",
    too_long: "Use at most 128 characters.",
    common: "This password is too common.",
    matches_email: "The password cannot be the same as your e-mail address.",
    matches_email_local: "The password cannot match the part of your e-mail address before @.",
  },
  tooManyAttempts: "Too many attempts.",
  busy: "The server is busy.",
  tryLater: "Try again later.",
  tryAgainIn: (seconds) => {
    const [count, unit] = seconds > 90 ? [Math.ceil(seconds / 60), "minute"] : [seconds, "second"];
    return `Try again in ${count} ${unit}${count === 1 ? "" : "s"}.`;
  },
  wrongOrigin: "This page could not complete the request.",
  unsupportedMedia: "This request could not be completed.",
  inviteAccountExists: "This e-mail address already has an account.",
  inviteSignedInAsOther:
    "Another person is signed in in this browser. Sign out, then continue with the invited address.",
};
