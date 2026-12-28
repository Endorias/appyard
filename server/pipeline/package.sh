#!/bin/sh
# Pipeline step 1: fetch one commit, install its dependencies, and pack /app as an image layer.
set -eu
mkdir -p /work/app
cd /work/app
git init -q
git -c "http.extraHeader=Authorization: Basic $GIT_AUTH" fetch -q --depth 1 "http://git:8080/$APP_ID.git" "$COMMIT"
git checkout -q "$COMMIT"
rm -rf .git
if [ -f package.json ]; then
  npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    --cache /tmp/npm --https-proxy=http://egress:3128 --proxy=http://egress:3128
fi
tar -C /work -cf /work/layer.tar --owner=1000 --group=1000 app
