# Version updates

Move from one release to the next without losing data.

## Before you start

1. **Read the release notes** for the version you are installing on the [releases page](https://github.com/TellZM-org/TellZM/releases). Security and breaking changes are listed at the top.
2. **Back up** with `./backup.sh` and copy the folder somewhere safe. Do not change version without a good backup.

## Update steps

1. Download the files of the new release and put `compose.yaml`, `Caddyfile`, `.env.example`, `setup.sh`, `backup.sh` and `restore.sh` in the place of the old ones. Your `.env` and the `backups` folder stay.
2. In `.env`, set `TELLZM_VERSION` to the new release. The release notes name new settings, if there are any.
3. Fetch the new images and start them:

```sh
docker compose pull && docker compose up -d --force-recreate
```

Do not leave `--force-recreate` out: without it, a container can lose its name in the network, and `migrate` says `Can't reach database server`. The same command repairs that.

TellZM is not reachable for about a minute. The `migrate` service prepares the database before the API starts.

### What `migrate` prints

When it succeeds, the log has a line like:

`The database is ready for TellZM <version>: nothing to change.`

or

`The database is ready for TellZM <version>: N steps done.`

When the database is **newer** than the package, migrate refuses. The message tells you to set `TELLZM_VERSION` to the version the database belongs to, or restore a backup from the version you are trying to run.

When a migrate **stopped halfway** in a migration step, migrate refuses with:

`An upgrade stopped halfway, in the step "<name>". TellZM cannot work with this database any more. Restore the backup you made before the upgrade, with the version it was made with: ./restore.sh <folder>`

If another migrate is already running, you may see:

`Another upgrade of this database is running. Waiting for it to finish.`

and eventually `The other upgrade is still running. Look at its log: docker compose logs migrate` if it takes too long.

## Go back to the old version

The database of a new release cannot be used by an old one, so going back means restoring the backup you made before:

1. Put the files of the **old** release back (`compose.yaml`, `Caddyfile` and the scripts).
2. Run `./restore.sh backups/<folder>`. It also sets `TELLZM_VERSION` back.

What was written after the backup is lost.

## When migrate stops halfway

Do not keep changing `TELLZM_VERSION` hoping it will fix itself. Read `docker compose logs migrate` and keep its text: the next command starts the service again. Then put the files of the old release back and restore the backup you made before:

```sh
./restore.sh backups/<folder>
```

That puts back the database, files, and `.env` from before the failed migrate.

After a clean restore, fix the issue (disk space, wrong tag, notes you skipped) and try again with a fresh backup.

## Related pages

- [Backup](/docs/self-hosting/backup)
- [Install](/docs/self-hosting/install)
