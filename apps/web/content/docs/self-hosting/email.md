# Email (optional)

TellZM works without outbound email. Invitations and password resets still work; delivery is different.

## Without email

When neither SMTP nor Resend is set:

- **Invitations:** an owner or admin of the company who invites somebody sees the link and passes it on: **No email was sent. Copy the link below and give it to them.** It is shown only once; **Resend** makes a new one. Other members can invite people who already have an account.
- **Forgot password:** the sign-in page accepts the request with the same answer whether or not the address exists, but no mail is sent. Ask an owner or admin for a **Reset password link**, or use the server command below.
- **Owner locked out:** someone with shell access on the server runs `docker compose exec api tellzm owner-recover --email <address>` (see [Accounts](/docs/self-hosting/accounts)).

## Configure SMTP

Uncomment and set the mail block in `.env`. A typical STARTTLS setup:

```env
SMTP_HOST=smtp.your-domain.com
SMTP_PORT=587
SMTP_USER=your-smtp-user
SMTP_PASSWORD=your-smtp-password
SMTP_SECURE=false
EMAIL_FROM=TellZM <tellzm@your-domain.com>
```

Then run `docker compose up -d`.

Rules from the settings check:

- If `SMTP_HOST` is set, **`EMAIL_FROM` is required**. Otherwise the API refuses to start with: `SMTP_HOST is set, so the sender address is needed too.`
- `SMTP_PORT` must be a number (for example `587`).
- `SMTP_SECURE` must be `true`, `false`, or `none`.

Alternatively, set `RESEND_API_KEY` instead of SMTP. `EMAIL_FROM` must then be an address of a domain that you confirmed at Resend.

## Test that mail works

1. Set SMTP (or Resend) and `EMAIL_FROM`, then `docker compose up -d`.
2. Invite a workspace member using an address you can read.
3. The email should arrive within a minute. If it does not, look for the reason with `docker compose logs api | grep -i mail`.

## When a setting is wrong

**At startup**, the API may exit before listening. The log shows:

```text
TellZM cannot start. Correct these settings and start again:
  EMAIL_FROM: SMTP_HOST is set, so the sender address is needed too.
```

(or another line naming `SMTP_PORT` or `SMTP_SECURE`).

**While sending**, a bad SMTP server answers with an error such as:

```text
SMTP: <reason from the server>
```

in the API log. A rejected recipient may log `[mail] refused for N recipient(s)`.

**No mail configured** but something still tries to send throws:

`Email NOT sent: this installation sends no mail. Set SMTP_HOST and EMAIL_FROM, or RESEND_API_KEY on the API and restart it.`

That comes from the mail layer when a message is queued without proper settings.

## Related pages

- [Settings](/docs/self-hosting/settings)
- [Accounts](/docs/self-hosting/accounts)
