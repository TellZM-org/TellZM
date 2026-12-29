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

### When people would lose projects

From release 1.1.0, the role setting **View Projects** decides [which projects a person sees](/docs/help/who-can-see-a-project). Before, everybody could open every project of a workspace. Members keep their access: the built-in role **Member** is set to **Workspace** if it still has its old standard value. Guests, and people with a role that somebody limited, can lose projects.

Then `migrate` stops before it changes anything, and TellZM does not start. The log lists the people, with the number of projects they keep:

```sh
docker compose logs migrate
```

You have two ways to go on:

- **Keep their access.** Set `TELLZM_VERSION` back to the version you used until now and start it with `docker compose up -d --force-recreate`. The database is unchanged, so you need no backup for this. Give the people a role with **Workspace**, or add them to their projects (a role with **None** opens no project, also not to its members). Then upgrade again.
- **Accept it.** Put `PROJECT_LIMITS_CONFIRMED=true` into `.env` and run `docker compose up -d --force-recreate` again. After the upgrade you can remove the line.

To see the list before you upgrade, while the old version is still running, name the new version in the command:

```sh
TELLZM_VERSION=1.1.0 docker compose run --rm --no-deps migrate tellzm migrate --check
```

It only reads.

### When you come from a version before 1.2.0

Several rights of a role count for the first time. The upgrade raises their stored values once, so that everybody can go on with tasks, projects and sections as before. Afterwards, look at **Settings → Roles** and limit what you want: [What a role allows](/docs/help/what-a-role-allows).

### Check the background jobs

TellZM runs regular jobs, such as the Google Sheets syncs and the daily clean-ups, from a list of schedules. From
release 1.1.0 you can check that list against your data:

```sh
docker compose exec api tellzm schedules
```

The last line counts the schedules by state: how many are `ok`, and how many are in each of the other states. `ok` means
the schedule is there and right. Each other line names one schedule that is not right yet:

- `incomplete`: the schedule is there, but its data is missing.
- `missing`: a schedule that should be there is not.
- `unexpected`: a schedule is there that should not be, such as the schedule of a paused or deleted Google Sheets sync.
- `failed`: TellZM could not check or fix the schedule. The API log says why: `docker compose logs api`.

The command ends with 0 when every schedule is `ok`, and with 1 otherwise.

To put missing or wrong schedules right, restart the API:

```sh
docker compose restart api
```

TellZM fixes them when it starts. The command does not change anything; only the start does.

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
