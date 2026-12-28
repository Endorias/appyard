#!/usr/bin/env bash
# Moves everything to another machine: settings, projects, source history and app data.
#   ./move.sh pack FILE     on the old machine
#   ./move.sh unpack FILE   on the new machine, then run ./setup.sh
set -euo pipefail
cd "$(dirname "$0")"
usage() { echo "Usage: ./move.sh pack|unpack FILE" >&2; exit 1; }
[ $# -eq 2 ] || usage
files() { docker run --rm -i --network none -v "appyard_files:/files$1" "${@:2}"; }

case "$1" in
  pack)
    [ ! -e "$2" ] || { echo "$2 already exists" >&2; exit 1; }
    umask 077
    work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
    # Pause so that nothing is written while copying. Images are left out: the new machine rebuilds them.
    docker compose stop
    files :ro node:24-slim tar -C /files --exclude=./appyard/registry -cf - . > "$work/files.tar" || { docker compose start; exit 1; }
    docker compose start
    cp .env "$work/env"
    tar -C "$work" -czf "$2" files.tar env
    echo "Saved $2. It contains your API key and all app data, so keep it private."
    ;;
  unpack)
    if [ -f .env ] || docker volume inspect appyard_files >/dev/null 2>&1; then
      echo "Appyard is already set up on this machine. Nothing was changed." >&2; exit 1
    fi
    umask 077
    work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
    tar -C "$work" -xzf "$2"
    docker compose create >/dev/null
    files "" node:24-slim tar -C /files -xpf - < "$work/files.tar"
    cp "$work/env" .env
    echo "Restored. Now run ./setup.sh. Your apps are rebuilt from their source and start by themselves."
    ;;
  *) usage ;;
esac
