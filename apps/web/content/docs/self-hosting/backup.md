# Backup and restore

Back up before a version change or any risky change. The scripts live in your install folder next to `compose.yaml`.

## What `./backup.sh` does

```sh
./backup.sh
```

While TellZM keeps running, the script:

1. Dumps the PostgreSQL database to `database.dump` (custom format).
2. Archives `uploads` and `thumbnails` from the API volumes into `files.tar.gz`.
3. Copies `.env` to `settings.env` (this file holds **every secret** of the installation).
4. Writes `checksums.txt` with SHA-256 hashes of those three files.

Output goes under `backups/tellzm-<TELLZM_VERSION>-<UTC timestamp>/`. On success you see:

`Done: backups/<folder>`

If anything fails, the script stops with `The backup FAILED:` and leaves nothing usable under a finished folder name. A partial folder may remain as `backups/.unfinished-…` with a warning not to use it.

When `STORAGE_S3_BUCKET` is set in `.env`, the script reminds you:

`Your files are in an S3 store. They are NOT in this backup: save that store too.`

Treat a backup like `.env`: store it encrypted and off the server.

## Copy to another machine

Copy the whole `backups/<folder>` directory to safe storage or another server. You need the folder intact: `database.dump`, `files.tar.gz`, `settings.env`, and `checksums.txt`.

## Daily backup with cron

Example as the user that runs Docker, from the install folder:

```cron
0 2 * * * cd /path/to/tellzm && ./backup.sh >>/var/log/tellzm-backup.log 2>&1
```

Rotate or prune old folders yourself; TellZM does not delete backups for you.

## Restore with `./restore.sh`

On the **same** server or a **new** one:

1. Put the release files (`compose.yaml`, `Caddyfile`, scripts, …) in one folder.
2. Put the backup folder inside it, for example `backups/tellzm-1.2.3-…`.
3. Run:

```sh
./restore.sh backups/<folder>
```

The script checks that all four files exist and that `checksums.txt` verifies. If `.env` already exists and `ENCRYPTION_KEY` differs from the backup, it refuses: `The .env file here belongs to another installation than this backup. Nothing was changed.`

It asks you to type `replace` to continue (or pass `--yes` as the second argument to skip the prompt).

Restore stops TellZM, recreates the database from the dump, replaces files in the volumes, flushes Redis, writes the backup's `.env` (keeping a copy of the previous `.env` as `.env.before-restore-…`), and starts everything again.

A restore also removes the jobs that were waiting, such as queued mails, webhook deliveries and delayed workflow steps; regular jobs come back when TellZM starts. In a release before 1.1.0 the Google Sheets syncs do not come back after a restore, so pause and then resume each sync once.

On success:

`Done. TellZM <version> runs again with the data of <folder>. Everybody has to sign in again.`

On a **new** server you can use `restore.sh` **instead of** `./setup.sh`, as the script header says.

If restore stops halfway, it prints `The restore stopped:` and tells you to fix the cause and run the same command again.

## Check a backup without restoring

On any computer, in the folder of the backup:

```sh
sha256sum -c checksums.txt
```

That proves that nothing was changed or lost since the backup was made. The only full proof is to restore it on another computer: put the files of the release and the backup folder there and run `restore.sh`. Do that once before you need it.

## Related pages

- [Version updates](/docs/self-hosting/upgrade)
- [Settings](/docs/self-hosting/settings) — object storage and `.env`
