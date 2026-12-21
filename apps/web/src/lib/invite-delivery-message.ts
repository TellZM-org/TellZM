/** What the routes that create or resend an invitation say about its delivery (spec 081 T076). */
export type InviteDelivery = {
  /** False only when no email left the API. */
  emailQueued?: boolean;
  /** Self-hosted edition only, and shown once. */
  inviteUrl?: string;
};

/** Null when an email is on its way: the screen then says what it always said. */
export function noEmailMessage({ emailQueued, inviteUrl }: InviteDelivery): string | null {
  if (emailQueued !== false) return null;
  return inviteUrl
    ? "No email was sent. Copy the invitation link and give it to them."
    : "The person was invited, but no email could be sent. Resend the invitation later.";
}
