#!/usr/bin/env bash
# Sets up and starts Appyard. Safe to run again, for example after changing .env or updating the code.
set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "$1" >&2; exit 1; }
command -v docker >/dev/null || fail "Install Docker first: https://docs.docker.com/get-docker/"
docker info >/dev/null 2>&1 || fail "Docker is not running. Start it and try again."

export ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-}"
if [ ! -f .env ] && [ -z "$ANTHROPIC_API_KEY" ] && [ -t 0 ]; then
  echo "With a Claude API key (from platform.claude.com) you can type requests on Appyard's own page."
  echo "Using Appyard from Claude Desktop needs no key."
  read -rsp "API key, not shown while you type, or Enter to skip: " ANTHROPIC_API_KEY
  echo
fi

if node -e 'process.exit(process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; then
  exec node install/run.mjs
fi
docker build -q -t appyard-setup install >/dev/null
# The folder keeps its own path inside the container, because Docker remembers it as Appyard's folder.
exec docker run --rm -e ANTHROPIC_API_KEY -e BUILD_BASE -e TZ="$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')" -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" \
  appyard-setup node install/run.mjs
