# Accounts and sign-in

TellZM uses built-in accounts on your server. There is no separate identity provider.

## One company per installation

The first setup creates **one company** and its first workspace. That company can have many workspaces and members. There is no second company on the same installation.

See [Getting started](/docs/help/getting-started) and [Inviting people](/docs/help/seats-and-invites) for everyday use.

## Invitations and roles

- **Workspace:** **Settings → Members** — choose a role and invite by email. Only an owner or admin of the company can bring in somebody new; other admins of the workspace invite people who are in the company already.
- **Company:** account menu → company **Settings → Members** — only owners and admins; only an owner can invite another owner.

Invitation links work once, for 14 days, for the address you invited.

Roles control what people can do in the company and in each workspace. Custom workspace roles live under **Settings → Roles**.

## Two-step sign-in

Members can turn on two-step sign-in under **Account security** with an authenticator app. Recovery codes are shown once.

Company owners and admins can open company **Security** and require two-step sign-in for everyone. The admin who turns the requirement on must already use two-step sign-in.

An admin can **Reset two-step sign-in** for a member who lost phone and codes. An admin **cannot** reset an owner's two-step sign-in; only another owner or the server command can.

Two-step sign-in protects signing in. An AI assistant that was connected before keeps its own access until the person or an admin disconnects it under **Settings → AI Assistants**.

## Sessions

Signed-in members can see active sessions under **Account security** and end one session or all other sessions. Changing your password ends other sessions.

Assistants that you connected stay connected after you **change** your password. If you think somebody else used your account, end them too, with **Revoke** under **AI Assistants** in the workspace settings. A password **reset** with a link ends your sessions and disconnects all your assistants.

## Remove somebody

Deactivate or remove members from **Settings → Members** (workspace or company). The last owner of a company cannot be removed until another owner exists.

## Recovery with `tellzm` on the server

Run these inside the API container from your install folder.

### New setup code (before setup is finished)

```sh
docker compose exec api tellzm setup-code
```

- **Stdout:** the code (one line).
- **Stderr:** `Open <your app URL>/setup and enter this code. Earlier codes no longer work.`
- **If setup is already done:** stderr `This installation is already set up.` and exit code 1.

### Owner recover (owner cannot sign in)

```sh
docker compose exec api tellzm owner-recover --email <address>
```

- **Stdout:** a reset link (`…/sign-in/reset#token=…`). The part after `#` is not sent to servers when the person uses it.
- **Stderr:** `Two-step sign-in is off and all sessions have ended. The link works once, for one hour:` (and sometimes a line about making someone an owner).
- **`No account uses the address …`** when the email is unknown.
- **`This person is not an owner. If the owner has left, add --make-owner to make this person one.`** when the target is not an owner.
- **`--make-owner`** makes a member an owner first (only when they belong to one company). With several companies, add **`--company <slug>`**.
- **`This person belongs to more than one company. Say which one with --company <slug>.`** when `--make-owner` is ambiguous.

Only someone who can run Docker on the machine should use this command. It is recorded in the security log.

### Version

```sh
docker compose exec api tellzm version
```

Prints the package version (one line on stdout).

### Other commands

```sh
docker compose exec api tellzm --help
docker compose exec api tellzm migrate --help
```

`tellzm migrate` runs automatically in the `migrate` service when you `docker compose up`. You rarely run it by hand.

## Admin password links in the app

Company owners and admins can use **Reset password link** on the members list. The link is valid for 24 hours and shown only once. It opens `/sign-in/reset#token=…`.

An admin cannot reset an owner's password or two-step settings; only another owner or `owner-recover` can.

## Related pages

- [Email](/docs/self-hosting/email) — when mail is not configured
- [Getting started](/docs/help/getting-started)
