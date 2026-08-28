#!/bin/sh
# Install this repo's git hooks. `.git/hooks` is not tracked, so a fresh clone
# has no protection until this is run - and nothing on screen says so.
set -e
root=$(git rev-parse --show-toplevel)
cp "$root/scripts/hooks/pre-push" "$root/.git/hooks/pre-push"
chmod +x "$root/.git/hooks/pre-push"
echo "installed .git/hooks/pre-push (v1 refusal + stale-docs refusal)"

# `gh` resolves its target repo from the remotes, and this clone has TWO -
# origin (v2) and upstream (v1). With no default set it picks v1, so `gh run`,
# `gh api`, `gh secret set` and `gh workflow run` all act on PRODUCTION from
# inside the v2 tree. The pre-push hook does not cover this: it matches URLs on
# `git push`, and `gh` is not a push. Measured 2026-08-28 - `gh repo view` in
# this checkout answered `rupashverz/verz-company-brain`.
# Stored in .git/config, which is untracked, so it is lost on a fresh clone
# for the same reason the hooks are.
# Assert the target before pinning it. Pointing gh at whatever origin happens
# to be would pin it to v1 in a v1 clone, which is the exact opposite of the
# point - the same discipline the db-writing scripts follow.
origin_url=$(git -C "$root" remote get-url origin)
case "$origin_url" in
  *verz-company-brain-v2*)
    git config --local remote.origin.gh-resolved base
    echo "set gh default repo to origin (v2), so gh cannot act on v1"
    ;;
  *)
    echo "REFUSING to pin gh: origin is , not a -v2 remote" >&2
    exit 2
    ;;
esac
