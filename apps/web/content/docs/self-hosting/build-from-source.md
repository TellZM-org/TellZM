# Build from source

You can build the `tellzm-api` and `tellzm-web` images yourself instead of pulling from the registry.

## Requirements

Building both images needs the full source tree, Docker, Node.js 20 for local checks, and about 8 GB of memory (see [CONTRIBUTING](https://github.com/TellZM-org/TellZM/blob/main/CONTRIBUTING.md) in the public repository).

## Build the images

From the root of the source tree:

```sh
docker build -f docker/api.Dockerfile --build-arg TELLZM_VERSION=1.2.3 -t ghcr.io/tellzm-org/tellzm-api:1.2.3 .
docker build -f docker/web.Dockerfile --build-arg TELLZM_VERSION=1.2.3 -t ghcr.io/tellzm-org/tellzm-web:1.2.3 .
```

Use your real version string in both places. The Dockerfiles embed `TELLZM_VERSION` in the image.

## Use your images with Compose

`compose.yaml` loads:

`${TELLZM_IMAGES:-ghcr.io/tellzm-org}/tellzm-api:${TELLZM_VERSION}`

and the same prefix for `tellzm-web`.

**Option A — default prefix:** Tag exactly as in the build commands above and set `TELLZM_VERSION=1.2.3` in `.env`. You do not need `docker compose pull` if the tags already exist locally.

**Option B — your own prefix:** Add to `.env` before `docker compose up -d`:

```env
TELLZM_IMAGES=myregistry.example.test/myorg
```

Then tag images as `myregistry.example.test/myorg/tellzm-api:1.2.3` and `…/tellzm-web:1.2.3`.

Third-party images in `compose.yaml` (Caddy, PostgreSQL, Redis, draw.io) still come from their own registries unless you mirror them the same way.

## Offer your changed source (AGPL)

TellZM is under AGPL-3.0. If you run a version you modified, you must offer corresponding source to users who interact with it over a network.

Set in `.env`:

```env
SOURCE_URL=https://example.test/where-your-source-lives
```

The browser receives this through the runtime config. **About TellZM** in the account menu links there. If you leave `SOURCE_URL` unset, the web app defaults to the public tag tree for your `TELLZM_VERSION` on GitHub.

Keep `SOURCE_URL` reachable for as long as you run that build.

## Related pages

- [Install](/docs/self-hosting/install)
- [Version updates](/docs/self-hosting/upgrade)
