#!/bin/bash
# One-time setup for the Laravel sync on the Laravel cPanel host.
#
# Run from inside ~/brain-sync:   bash setup.sh
#
# What it does, and nothing else:
#   1. downloads Node 22 into ./node (no root, nothing outside this folder)
#   2. installs the two packages the sync needs (npm ci, pinned by the lockfile)
#   3. creates .env.local from the template if it is missing, mode 600
#   4. writes run-laravel-sync.sh, the one line cron will call
#
# Safe to run twice: each step skips what is already done.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$PWD"
NODE_MAJOR=22

if [ ! -x "$ROOT/node/bin/node" ]; then
  echo "== Downloading the latest Node $NODE_MAJOR"
  BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  mkdir -p "$ROOT/.dl"
  curl -fsS -m 60 "$BASE/SHASUMS256.txt" -o "$ROOT/.dl/SHASUMS256.txt"
  FILE=$(grep -E 'linux-x64\.tar\.gz$' "$ROOT/.dl/SHASUMS256.txt" | awk '{print $2}' | head -1)
  [ -n "$FILE" ] || { echo "Could not find a linux-x64 tarball in SHASUMS256.txt"; exit 1; }
  echo "   $FILE"
  curl -fS -m 300 "$BASE/$FILE" -o "$ROOT/.dl/$FILE"
  # Verify against the checksum list published beside it.
  (cd "$ROOT/.dl" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c -)
  mkdir -p "$ROOT/node"
  tar -xzf "$ROOT/.dl/$FILE" -C "$ROOT/node" --strip-components=1
  rm -rf "$ROOT/.dl"
fi
export PATH="$ROOT/node/bin:$PATH"
echo "== Node $(node --version), npm $(npm --version)"

echo "== Installing dependencies (mysql2, @supabase/supabase-js)"
npm ci --omit=dev --no-audit --no-fund

if [ ! -f "$ROOT/.env.local" ]; then
  cat > "$ROOT/.env.local" <<'EOF'
# Do NOT put quotes around values. The sync's reader keeps them as part of the value.
NEXT_PUBLIC_SUPABASE_URL=https://jevlmkmfchxuwpuehmgy.supabase.co
SUPABASE_SERVICE_ROLE_KEY=
LARAVEL_DB_HOST=127.0.0.1
LARAVEL_DB_PORT=3306
LARAVEL_DB_NAME=
LARAVEL_DB_USER=
LARAVEL_DB_PASSWORD=
EOF
  chmod 600 "$ROOT/.env.local"
  echo "== Created .env.local (empty values) - fill it in next"
else
  chmod 600 "$ROOT/.env.local"
  echo "== .env.local already exists - left as it is"
fi

cat > "$ROOT/run-laravel-sync.sh" <<'EOF'
#!/bin/bash
# The line cron runs. Same script the VPS ran: scripts/sync-laravel.mjs
cd "$(dirname "$0")" || exit 1
export TZ=Asia/Singapore
export PATH="$PWD/node/bin:$PATH"
mkdir -p logs
LOG=logs/laravel-sync.log
# Keep the log from growing forever: if over ~2 MB, keep the last 4000 lines.
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 2000000 ]; then
  tail -n 4000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi
echo "=== $(date '+%F %T %Z') laravel sync start" >> "$LOG"
node scripts/sync-laravel.mjs >> "$LOG" 2>&1
rc=$?
echo "=== $(date '+%F %T %Z') laravel sync exit $rc" >> "$LOG"
exit $rc
EOF
chmod 700 "$ROOT/run-laravel-sync.sh"

echo
echo "Done. Next: fill in .env.local, then run:  node/bin/node preflight.mjs"
