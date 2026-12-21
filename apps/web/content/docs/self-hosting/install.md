# Install TellZM

You run TellZM on a server you control. This page takes you from an empty machine to your first task.

## What you need

- **Computer**: two processor cores, at least 4 GB of memory, and 20 GB of free disk.
- **Docker**: a recent Docker Engine with the Compose plugin (`docker compose`).
- **A name**: the address people will open in the browser, for example `projects.example.org`. The diagram editor uses **`draw.`** plus the same name (for example `draw.projects.example.org`). An IP address cannot be used as the name.
- **Network**: ports **80** and **443** on the server must be open to the people who will use TellZM (only the built-in proxy uses them).

TellZM does not need outgoing internet for itself. With a public name, the proxy may ask Let's Encrypt for a certificate.

## Download the files

On the [releases page](https://github.com/TellZM-org/tellzm/releases) of the public repository, download the source archive for the version you want. Unpack it on your server into **one folder**. You need at least:

- `compose.yaml`
- `.env.example`
- `Caddyfile`
- `setup.sh`

Optional but useful: `backup.sh` and `restore.sh`.

## First start on a server

1. In that folder, run `./setup.sh`. It asks for the name if you did not pass it. It creates `.env` with new random secrets and does **not** change an existing `.env`.
2. Run `docker compose up -d`. The `migrate` service runs `tellzm migrate` once; the API starts only after it succeeds.
3. Read the setup code from the API log:
   ```sh
   docker compose logs api | grep 'Setup code'
   ```
   Each API start prints a new code; older codes stop working. To print another code:
   ```sh
   docker compose exec api tellzm setup-code
   ```
4. Open `https://<your name>/setup` in the browser and finish setup. See [Getting started](/docs/help/getting-started).

`setup.sh` ends with the same numbered steps when it succeeds.

## Try it on your own computer (localhost)

For a quick try on the same machine:

```sh
./setup.sh localhost 8080
docker compose up -d
```

Open `http://localhost:8080/setup`. Use **Chrome, Edge, or Firefox**. Safari does not keep sign-in on `http://localhost`.

Another port works **only** with `localhost`.

## A private network name

If only your LAN knows the name (for example it ends in `.lan`, `.local`, `.internal`, `.home.arpa`, `.test`, or `.localdomain`), `setup.sh` sets `CERTIFICATE=tls internal`. Caddy makes a certificate on the server. Browsers warn until you trust that certificate on each device.

You still need `your.name` and `draw.your.name` to resolve to the server inside your network (DNS or hosts file).

## A server without internet

On a computer that **can** reach the internet, put the files of the release in a folder and fetch the images:

```sh
./setup.sh your.name
docker compose pull
docker save -o tellzm-images.tar $(docker compose config --images)
```

Copy `tellzm-images.tar` and the folder, with its `.env`, to the server. There:

```sh
docker load -i tellzm-images.tar
docker compose up -d
```

The name must end in `.lan`, `.internal` or one of the other private endings above, because Let's Encrypt cannot be asked without internet. Otherwise set `CERTIFICATE=tls internal` in `.env`.

## When something fails

**Names do not point here.** Check that your name and `draw.<name>` resolve to this server. `setup.sh` reminds you after it writes `.env`.

**Ports already in use.** For a try on your own computer, delete `.env` before the first start and run `./setup.sh localhost 8080` with another port. On a server, stop the other program that uses 80 or 443, or read [Another web server in front](/docs/self-hosting/settings).

**A service will not start.** Inspect status and logs:

```sh
docker compose ps
docker compose logs proxy
docker compose logs migrate
docker compose logs api
docker compose logs web
```

If the API exits immediately, it often prints **TellZM cannot start. Correct these settings and start again:** with the setting name and what to fix. A wrong `ENCRYPTION_KEY` for an existing database says `ENCRYPTION_KEY is not the key this database was set up with. Put the old key back (it is in the settings file of your backup) and start again.`

**Migrate failed.** Read `docker compose logs migrate` for the exact message (for example a newer database than the package, or a migrate that stopped halfway).

## Next steps

- [Settings](/docs/self-hosting/settings) — every `.env` option
- [Email](/docs/self-hosting/email) — optional mail
- [Accounts](/docs/self-hosting/accounts) — people and sign-in
- [Backup](/docs/self-hosting/backup) — before you change anything important
