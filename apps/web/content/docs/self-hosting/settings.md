# Settings (`.env`)

The file `.env` holds the settings of your installation. `./setup.sh` creates it from `.env.example` on first use. After you change `.env`, run:

```sh
docker compose up -d --force-recreate
```

`compose.yaml` passes every line of `.env` to the API. It builds all addresses from `DOMAIN`, `SCHEME` and `PORT_IN_ADDRESS`, so you never write an address yourself.

If a required value is missing, still an example, or too short, the API refuses to start and names the setting. Secrets are never printed in logs.

## Every setting in `.env.example`

| Setting | What it does | Default in the example | When to change it |
|---|---|---|---|
| `TELLZM_VERSION` | Which release of the `tellzm-api` and `tellzm-web` images runs. | The release you downloaded | On every [version update](/docs/self-hosting/upgrade). |
| `DOMAIN` | The name people open in the browser; `draw.<DOMAIN>` is the diagram editor. | Empty until `setup.sh` fills it | Once at install; again only if you change the public name. |
| `POSTGRES_PASSWORD` | Password for the database inside Docker. | Empty until `setup.sh` fills it | Only on a fresh install. Keep the value that matches your data. |
| `REDIS_PASSWORD` | Password for Redis (queues and rate limits). | Empty until `setup.sh` fills it | Only on a fresh install. Keep the value that matches your data. |
| `ENCRYPTION_KEY` | Encrypts stored secrets. Without it, backups cannot be read. **Never change it** on an installation that already has data. | Empty until `setup.sh` fills it | Only if you restore an old `.env` from backup. |
| `AUTH_SECRET` | Signs the short passes (one minute) with which the browser calls the API. | Empty until `setup.sh` fills it | If somebody else may have seen it. Nobody has to sign in again. |
| `SCHEME` | `https` or `http` (HTTP only for `localhost`). | `https` | Set by `setup.sh`; change only if you know what you are doing. |
| `CERTIFICATE` | Extra Caddy TLS directive. `tls internal` makes a local certificate for private names. | Empty (Let's Encrypt on public names) | Set by `setup.sh` for private names; rarely edited by hand. |
| `HTTP_PORT` | Host port mapped to the proxy on port 80. | `80` | When 80 is taken (often with `localhost` and another port). |
| `HTTPS_PORT` | Host port mapped to the proxy on 443 (TCP and UDP). | `443` | When 443 is taken. |
| `PORT_IN_ADDRESS` | Port suffix in URLs, such as `:8080`. | Empty | Set by `setup.sh` when you pass a port to `./setup.sh localhost 8080`. |
| `IPV6` | `true` gives the containers IPv6 too, so that the proxy sees the real address of a visitor over IPv6. With `false`, all those visitors share one address, and with it the limits for wrong passwords. | `setup.sh` sets `true` when the server has IPv6 and Docker 27 or newer | Set `true` after an upgrade of Docker. Then run `docker compose down` and `docker compose up -d`; your data stays. |
| `SMTP_HOST` | Your SMTP server for outbound mail. | Commented out | When you want TellZM to send invitations and password emails itself. |
| `SMTP_PORT` | SMTP port (often `587` or `465`). | Commented out | With `SMTP_HOST`. |
| `SMTP_USER` | SMTP username, if the server requires it. | Commented out | With authenticated SMTP. |
| `SMTP_PASSWORD` | SMTP password. | Commented out | With `SMTP_USER`. |
| `SMTP_SECURE` | `true` (TLS from the start, port 465), `false` (STARTTLS), or `none`. | Commented (`false`) | Match what your provider expects. |
| `EMAIL_FROM` | Sender address on outbound mail. | Commented out | **Required** when `SMTP_HOST` is set. |
| `RESEND_API_KEY` | Alternative to SMTP: send through Resend. | Commented out | If you use Resend instead of `SMTP_*`. |
| `STORAGE_S3_ENDPOINT` | URL of an S3-compatible object store. | Commented out | When uploads should not live on the server disk. |
| `STORAGE_S3_REGION` | Region name for the store. | Commented out | With object storage. |
| `STORAGE_S3_BUCKET` | Bucket name. When set, uploads go to the bucket instead of the `uploads` volume. | Commented out | When you outgrow local disk or want separate file storage. |
| `STORAGE_S3_ACCESS_KEY_ID` | Access key for the bucket. | Commented out | With object storage. |
| `STORAGE_S3_SECRET_ACCESS_KEY` | Secret key for the bucket. | Commented out | With object storage. |
| `OUTBOUND_ALLOWED_HOSTS` | Comma-separated host names that workflows, webhooks, integrations, a virus scanner and a file store of a workspace may call even when they resolve to private addresses. | Commented out | When TellZM must reach servers on your LAN. |
| `LOG_RETENTION_DAYS` | Days to keep security and operational logs. | `90` in the comment | If you need a shorter or longer retention. |
| `PROJECT_LIMITS_CONFIRMED` | `true` lets an upgrade go on although people lose projects by it. See [Version updates](/docs/self-hosting/upgrade). | Commented out | When the upgrade to 1.1.0 stopped and you accept its list. Remove it afterwards. |
| `SENTRY_DSN` | Where the API sends error reports. | Commented out | If you use Sentry. Unset means nowhere. |
| `SOURCE_URL` | Link shown in **About TellZM** to your source code when you ship a modified build (AGPL). | Commented out | When you build from changed sources; see [Build from source](/docs/self-hosting/build-from-source). |

## Object storage (S3)

When `STORAGE_S3_BUCKET` is set, new uploads go to your S3-compatible store. The API uses `STORAGE_S3_ENDPOINT`, `STORAGE_S3_REGION`, `STORAGE_S3_ACCESS_KEY_ID`, and `STORAGE_S3_SECRET_ACCESS_KEY` together with the bucket name.

`FILE_PUBLIC_BASE_URL` still comes from your public name so download links work through the proxy.

**Backups:** `./backup.sh` copies files from the local `uploads` and `thumbnails` volumes. If `STORAGE_S3_BUCKET` is set, it prints:

`Your files are in an S3 store. They are NOT in this backup: save that store too.`

Back up the bucket with your provider's tools.

## Another web server in front

Only the `proxy` service opens ports on the server. If another web server already has 80 and 443:

1. Give TellZM other ports, for example `HTTP_PORT=8080` and `HTTPS_PORT=8443`. Leave `SCHEME` and `PORT_IN_ADDRESS` as they are: people still open `https://` and the name without a port.
2. Let the server in front pass connections for your name **and** for `draw.<your name>` to `HTTPS_PORT` without opening them (TLS passthrough; nginx calls it `ssl_preread`, HAProxy `mode tcp`, Traefik a TCP router with `passthrough`).
3. A public certificate needs port 80 too: pass `http://` for both names to `HTTP_PORT`.

To TellZM, all visitors then come from the address of the server in front. The limit on wrong passwords for one address (30 in 15 minutes) therefore counts for everybody together.

## Related pages

- [Email](/docs/self-hosting/email)
- [Version updates](/docs/self-hosting/upgrade)
