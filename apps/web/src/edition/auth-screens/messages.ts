import type { EditionAuthLocale } from "../../edition-types/auth";
import { AuthApiError } from "../local-auth/auth-fetch";
import { ar } from "./messages.ar";
import { en, type AuthMessages } from "./messages.en";

export type { AuthMessages };

export function messagesFor(locale: EditionAuthLocale): AuthMessages {
  return locale === "ar" ? ar : en;
}

function detail(err: AuthApiError, key: string): unknown {
  const { details } = err;
  return typeof details === "object" && details !== null ? (details as Record<string, unknown>)[key] : undefined;
}

/** Why a request was refused, in the chosen language. The API's own sentence is English, so it is never shown. */
export function authErrorMessage(err: unknown, locale: EditionAuthLocale): string {
  const m = messagesFor(locale);
  if (err instanceof TypeError) return m.serverUnreachable; // what fetch() throws
  if (!(err instanceof AuthApiError)) return m.genericError;

  const seconds = Number(detail(err, "retryAfterSeconds"));
  const when = seconds > 0 ? m.tryAgainIn(seconds) : m.tryLater;
  switch (err.code) {
    case "AUTH_WRONG_CURRENT_PASSWORD":
      return m.wrongCurrentPassword;
    case "AUTH_INVALID_CREDENTIALS":
      return m.invalidCredentials;
    case "AUTH_INVALID_CODE":
      return m.invalidCode;
    case "AUTH_CHALLENGE_EXPIRED":
      return m.challengeExpired;
    case "AUTH_LINK_INVALID":
      return m.linkInvalid;
    case "AUTH_PASSWORD_REJECTED": {
      const reasons = detail(err, "reasons");
      const known = Array.isArray(reasons) ? reasons.flatMap((reason) => m.passwordReasons[String(reason)] ?? []) : [];
      return known.join(" ") || m.passwordRejected;
    }
    case "AUTH_TOO_MANY_ATTEMPTS":
      return `${m.tooManyAttempts} ${when}`;
    case "AUTH_BUSY":
      return `${m.busy} ${when}`;
    case "AUTH_WRONG_ORIGIN":
      return m.wrongOrigin;
    case "UNSUPPORTED_MEDIA_TYPE":
      return m.unsupportedMedia;
    default:
      return m.genericError;
  }
}
