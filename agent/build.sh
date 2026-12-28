#!/bin/sh
# Clones the app's repository, lets the agent change it, and pushes the result. Prints progress as JSON lines.
# To use a different coding agent, replace the claude command and install that agent in the Dockerfile.
set -eu
git config --global user.name Appyard
git config --global user.email appyard@localhost
git config --global init.defaultBranch main
git config --global "http.http://git:8080/.extraHeader" "Authorization: Basic $GIT_AUTH"
git clone -q "http://git:8080/$APP_ID.git" /home/node/app
cd /home/node/app
git checkout -q -B main
echo node_modules >> .git/info/exclude

set -- -p --output-format stream-json --verbose --dangerously-skip-permissions \
  --append-system-prompt "$(cat /opt/appyard/guide.md)"
[ -n "${MODEL:-}" ] && set -- "$@" --model "$MODEL"
printf %s "$PROMPT" | claude "$@"

git add -A
git diff --cached --quiet || printf %s "$PROMPT" | git commit -q --cleanup=verbatim -F -
if git rev-parse -q --verify HEAD >/dev/null; then git push -q origin main; fi
