#!/bin/sh
# Build brain-sync-cpanel.tar.gz, the folder uploaded to the Laravel cPanel host.
# The sync scripts are copied from apps/web/scripts at build time, so there is
# one copy of them in this repo and the bundle cannot drift on its own.
set -e
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=$(mktemp -d)
mkdir -p "$out/brain-sync/scripts"
cp "$here/setup.sh" "$here/preflight.mjs" "$here/package.json" "$here/package-lock.json" "$out/brain-sync/"
for f in audit-log canonical-domain merge-rules paginate reconcile-deletions record-run suppression sync-laravel sync-verify verz-domains; do
  cp "$root/apps/web/scripts/$f.mjs" "$out/brain-sync/scripts/"
done
COPYFILE_DISABLE=1 tar -czf "$here/brain-sync-cpanel.tar.gz" -C "$out" brain-sync
rm -rf "$out"
echo "built $here/brain-sync-cpanel.tar.gz"
