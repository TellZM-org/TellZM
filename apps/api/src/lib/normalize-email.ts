/**
 * The one way an email address is compared and stored: trimmed, lower case.
 *
 * A leaf module on purpose (it imports nothing). The invite service, the
 * suppression service and the email webhook all need it, and the suppression
 * service is imported by the notification dispatcher, which the billing seat
 * service reaches through the billing notices — importing this helper from
 * the invite service closed an import cycle (seats → notices → dispatcher →
 * suppression → invites → seats).
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
