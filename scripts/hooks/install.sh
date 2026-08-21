#!/bin/sh
# Install this repo's git hooks. `.git/hooks` is not tracked, so a fresh clone
# has no protection until this is run - and nothing on screen says so.
set -e
root=$(git rev-parse --show-toplevel)
cp "$root/scripts/hooks/pre-push" "$root/.git/hooks/pre-push"
chmod +x "$root/.git/hooks/pre-push"
echo "installed .git/hooks/pre-push (v1 refusal + stale-docs refusal)"
