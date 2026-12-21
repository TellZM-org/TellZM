#!/bin/sh
# Makes the .env file of a new installation, with new secrets. It never changes one that is there.
#
#   ./setup.sh                        asks for the name
#   ./setup.sh tellzm.company.com
#   ./setup.sh localhost 8080         a trial on this computer, here on another port
set -eu
cd "$(dirname "$0")"

stop() { echo "$*" >&2; exit 1; }

[ ! -e .env ] || stop "There is already a .env file. Nothing was changed. To change a setting, edit that file."
[ -r .env.example ] || stop "The file .env.example is missing. Download all files of the release into one folder."

domain=${1-}
if [ -z "$domain" ]; then
  printf 'The name people will open, such as tellzm.company.com (or localhost): '
  read -r domain || stop "No name was given."
fi
domain=$(printf '%s' "$domain" | tr 'A-Z' 'a-z')
port=${2-}

case $domain in
  *://* | */*) stop "Give only the name, without https:// and without a path." ;;
  *[!a-z0-9.-]* | "" | .* | -* | *. | *..*) stop "\"$domain\" is not a name of a server." ;;
  example.com | *.example.com | example.org | *.example.org | example.net | *.example.net) stop "$domain is an example. Give the name of this server." ;;
  localhost | *[a-z]*.*[a-z]*) ;;
  *) stop "Give a full name such as tellzm.company.com. An IP address cannot be used: the diagram editor needs draw.<name>." ;;
esac
case $port in
  *[!0-9]*) stop "The port must be a number." ;;
esac
[ -z "$port" ] || [ "$domain" = localhost ] || stop "Another port works only with localhost."

scheme=https certificate=
case $domain in
  localhost) scheme=http ;;
  *.local | *.lan | *.internal | *.home.arpa | *.test | *.localdomain) certificate="tls internal" ;;
esac

# From Docker 27 on, a network with IPv6 needs no more settings than this.
ipv6=false
docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || docker=0
docker=${docker%%.*}
case $docker in
  '' | *[!0-9]*) ;;
  *) [ "$docker" -lt 27 ] || ! grep -q . /proc/net/if_inet6 2>/dev/null || ipv6=true ;;
esac

secret() {
  value=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  [ ${#value} -eq 64 ] || stop "This computer gave no random numbers."
  printf '%s' "$value"
}
postgres=$(secret)
redis=$(secret)
encryption=$(secret)
auth=$(secret)

umask 077
new=.env.new.$$
trap 'rm -f "$new"' EXIT
# The secrets go through the file, not through the arguments of a program, which others on this computer could see.
while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    DOMAIN=*) line="DOMAIN=$domain" ;;
    SCHEME=*) line="SCHEME=$scheme" ;;
    CERTIFICATE=*) line="CERTIFICATE=$certificate" ;;
    POSTGRES_PASSWORD=*) line="POSTGRES_PASSWORD=$postgres" ;;
    REDIS_PASSWORD=*) line="REDIS_PASSWORD=$redis" ;;
    ENCRYPTION_KEY=*) line="ENCRYPTION_KEY=$encryption" ;;
    AUTH_SECRET=*) line="AUTH_SECRET=$auth" ;;
    HTTP_PORT=*) [ -z "$port" ] || line="HTTP_PORT=$port" ;;
    HTTPS_PORT=*) [ -z "$port" ] || line="HTTPS_PORT=$((port + 1))" ;;
    IPV6=*) line="IPV6=$ipv6" ;;
    PORT_IN_ADDRESS=*) [ -z "$port" ] || line="PORT_IN_ADDRESS=:$port" ;;
  esac
  printf '%s\n' "$line"
done <.env.example >"$new"
# ln, unlike mv, does not replace a file that somebody made in the meantime.
ln "$new" .env 2>/dev/null || stop "There is already a .env file. Nothing was changed."

echo "Written: .env. Keep a copy in a safe place: without it, a backup cannot be read."
echo
if [ "$domain" = localhost ]; then
  echo "1. Use Chrome, Edge or Firefox: Safari does not sign in on localhost."
else
  echo "1. $domain and draw.$domain must point to this server, and ports 80 and 443 must be open."
  [ -z "$certificate" ] || echo "   The name is private, so the server makes its own certificate. Browsers warn until you trust it."
fi
echo "2. docker compose up -d"
echo "3. docker compose logs api | grep 'Setup code'"
echo "4. Open $scheme://$domain${port:+:$port}/setup and enter the code."
