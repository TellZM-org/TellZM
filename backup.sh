#!/bin/sh
# Saves the database, the files and the settings into a new folder in ./backups. TellZM keeps running.
# Copy that folder to another computer. It holds every secret of this installation: keep it as safe as .env.
set -eu
cd "$(dirname "$0")"

stop() { echo "The backup FAILED: $*" >&2; exit 1; }

[ -r .env ] || stop "there is no .env file in this folder."
version=$(sed -n 's/^TELLZM_VERSION=//p' .env)
name=tellzm-$version-$(date -u +%Y%m%d-%H%M%S)

umask 077
mkdir -p backups
# The folder gets its real name at the end, so one with a real name is always complete.
work=backups/.unfinished-$name
mkdir "$work" || stop "the folder $work could not be made."
trap 'if [ -d "$work" ]; then echo "What was saved so far is in $work. Do not use it." >&2; fi' EXIT

# The database first: a file that is uploaded in between is then saved although no record names it, which does no harm.
echo "Saving the database..."
docker compose exec -T postgres pg_dump -U tellzm -d tellzm --format=custom >"$work/database.dump" || stop "the database could not be read. Is it running? (docker compose ps)"
docker compose exec -T postgres pg_restore --list <"$work/database.dump" >/dev/null || stop "the copy of the database cannot be read back."

echo "Saving the files..."
docker compose run --rm --no-deps -T --entrypoint tar api -czf - -C /data uploads thumbnails >"$work/files.tar.gz" || stop "the files could not be read."
gzip -t "$work/files.tar.gz" || stop "the copy of the files cannot be read back."

cp .env "$work/settings.env"
(cd "$work" && sha256sum database.dump files.tar.gz settings.env >checksums.txt) || stop "the checksums could not be written."

mv "$work" "backups/$name"
if grep -q '^STORAGE_S3_BUCKET=.' .env; then
  echo "Your files are in an S3 store. They are NOT in this backup: save that store too."
fi
echo "Done: backups/$name"
