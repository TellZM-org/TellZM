# Contributing to TellZM

Thank you for wanting to help. This page says how to do it and what happens afterwards.

## Before you write code

- **Found a bug?** Open a bug report. Say which version you run (account menu, **About TellZM**) and how to see the problem.
- **Have an idea?** Open an idea first and wait for an answer. It would be a pity if you wrote something that does not fit.
- **Found a security problem?** Do not open an issue. Follow [SECURITY.md](SECURITY.md).
- Small corrections need no issue. Send the pull request.

## Run it from source

You need Node.js 20, Docker and 8 GB of memory.

```sh
npm ci
npx prisma generate --schema packages/db/prisma/schema.prisma
npm run build --workspace=packages/shared-types --workspace=packages/page-doc --workspace=packages/db
npm run typecheck
cd apps/api && npx vitest run src/edition   # or any other file or folder; the same in apps/web
```

The tests of the API start their own databases in Docker. How to run the app itself from source is in the documentation, under **Self-hosting**.

## The rules of the code

- TypeScript is strict. `any` is not used.
- In `apps/api` and `packages/*` a relative import ends in `.js`. In `apps/web` it has no ending.
- Routes call services. Only services talk to the database.
- A new route needs an entry in `apps/api/src/lib/access-manifest.ts` that says who may call it, and a test for it.
- A change of the database needs a migration made with Prisma. A migration that was released is never edited.
- A correction comes with a test that fails without it.

## What happens to your pull request

TellZM is developed in a private repository, together with the cloud service. This public repository is written anew with each release. So:

1. The automatic checks run on your pull request.
2. A maintainer reads it. There is no promised time for that.
3. When it is accepted, we bring it into the private repository with your name as its author, test it there, and tell you.
4. It appears here with the next release, and we close the pull request with a link. GitHub will show it as "closed", not "merged". Your commit and your name are in the release.

Releases have no fixed dates.

## The contributor agreement

With your first pull request you accept the [contributor agreement](CLA.md) by ticking a box. You keep the copyright of your work. The agreement lets us offer it under AGPL-3.0 and also under the commercial licence, with which we pay for the work on TellZM.

## Behaviour

The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in this project.
