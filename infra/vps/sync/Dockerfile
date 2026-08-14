# brain-sync — runs the Laravel, Lark and Freshdesk sync scripts from a
# machine with a stable IP.
#
# Node 22, pinned rather than "lts". The Freshdesk sync failed on GitHub's
# Node 20 with "Node.js detected but native WebSocket not found" —
# @supabase/supabase-js needs a global WebSocket, which Node 20 does not have.
# It passed locally on Node 24, so the first scheduled run was where it
# surfaced. Pinning means the runtime cannot drift under the syncs unnoticed.
FROM node:22-slim

# The Lark sync shells out to `lark-cli`, which is invoked through npx and
# needs a writable npm cache. git is not required; ca-certificates is, for the
# HTTPS calls to Supabase, Freshdesk and Lark.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*

ENV TZ=Asia/Singapore
WORKDIR /app

# Dependencies first, so a change to a sync script does not reinstall them.
COPY apps/web/package.json apps/web/package-lock.json ./
# --omit=dev: the syncs need @supabase/supabase-js and mysql2, not Next or
# the type packages. Roughly a tenth of the image.
RUN npm ci --omit=dev

# Only what the scripts actually reach for. Copying the whole app would drag
# in .next, the UI and every dev dependency for no benefit.
COPY apps/web/scripts ./scripts
COPY apps/web/lib ./lib

# No CMD and no ENTRYPOINT on purpose. This image is invoked one script at a
# time from the host's crontab:
#
#   docker compose run --rm brain-sync node scripts/sync-laravel.mjs
#
# so cron owns the schedule, the logging and the failure mail, and a person
# can run exactly the same line by hand to test one.
