#!/bin/sh
# Puts a backup back, with the version of TellZM it was made with:  ./restore.sh backups/<folder>
# On a new server: put the files of the release and the backup folder there and run this instead of setup.sh.
# What is there now is replaced. It asks first; --yes after the folder leaves the question out.
set -eu
cd "$(dirname "$0")"

stop() { echo "$*" >&2; exit 1; }

from=${1-}
[ -n "$from" ] || stop "Which backup? ./restore.sh backups/<folder>"
for file in database.dump files.tar.gz settings.env checksums.txt; do
  [ -r "$from/$file" ] || stop "$from is not a complete backup: $file is missing. Nothing was changed."
done
(cd "$from" && sha256sum --quiet -c checksums.txt) || stop "$from is damaged. Nothing was changed."

setting() { sed -n "s/^$1=//p" "$2"; }
if [ -e .env ] && [ "$(setting ENCRYPTION_KEY .env)" != "$(setting ENCRYPTION_KEY "$from/settings.env")" ]; then
  stop "The .env file here belongs to another installation than this backup. Nothing was changed."
fi
version=$(setting TELLZM_VERSION "$from/settings.env")

if [ "${2-}" != --yes ]; then
  echo "This replaces all data of $(setting DOMAIN "$from/settings.env") on this server with the backup, and sets the version to $version."
  printf 'Type "replace" to go on: '
  read -r answer || answer=
  [ "$answer" = replace ] || stop "Nothing was changed."
fi

umask 077
if [ -e .env ]; then
  cp .env ".env.before-restore-$(date -u +%Y%m%d-%H%M%S)"
fi
cp "$from/settings.env" .env

failed() { stop "The restore stopped: $* TellZM is not running. Correct the cause and run the same command again."; }

docker compose stop proxy web api migrate || failed "the services could not be stopped."
docker compose up -d --wait postgres redis || failed "the database did not start."

echo "Restoring the database..."
# Into a new database, which takes the place of the old one only when everything is in it.
sql() { docker compose exec -T postgres psql -q -U tellzm -d postgres -v ON_ERROR_STOP=1 -c "$1"; }
sql 'DROP DATABASE IF EXISTS tellzm_restoring WITH (FORCE)' || failed "the database could not be prepared."
sql 'CREATE DATABASE tellzm_restoring' || failed "the database could not be prepared."
docker compose exec -T postgres pg_restore -U tellzm -d tellzm_restoring --exit-on-error <"$from/database.dump" || failed "the database could not be restored."
# Otherwise whoever signed out, or was signed out, after the backup was made would be signed in again.
docker compose exec -T postgres psql -q -U tellzm -d tellzm_restoring -v ON_ERROR_STOP=1 -c 'DELETE FROM "LocalSession"' || failed "the old sign-ins could not be removed."
sql 'DROP DATABASE IF EXISTS tellzm WITH (FORCE)' || failed "the old database could not be replaced."
sql 'ALTER DATABASE tellzm_restoring RENAME TO tellzm' || failed "the old database could not be replaced."

echo "Restoring the files..."
docker compose run --rm --no-deps -T --entrypoint sh api -c \
  'find /data/uploads /data/thumbnails -mindepth 1 -delete && tar -xzf - -C /data' <"$from/files.tar.gz" || failed "the files could not be restored."

# Jobs that were waiting belong to the data that was replaced. The regular ones are made again at the start.
docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli FLUSHALL' >/dev/null || failed "the waiting jobs could not be removed."

# The settings of the backup can give the network another form; only new containers then keep their names in it.
docker compose up -d --force-recreate || failed "the services did not start."
echo "Done. TellZM $version runs again with the data of $from. Everybody has to sign in again."
