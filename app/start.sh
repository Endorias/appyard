#!/bin/sh
set -eu
for entry in server.js server.mjs; do
  [ -f "$entry" ] && exec node "$entry"
done
[ -f package.json ] && exec npm start --cache /tmp/npm
[ -f index.html ] && exec node /opt/appyard/static.mjs
echo "Nothing to run: add server.js, a start script in package.json, or index.html" >&2
exit 1
