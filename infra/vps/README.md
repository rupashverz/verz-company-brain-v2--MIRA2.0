# The VPS

> **Being retired (December 2026).** The Laravel sync now runs on the cPanel
> host: see [`../cpanel/README.md`](../cpanel/README.md). What follows is history,
> and still describes the worker behind the console's two "run" buttons.

Almost everything in this programme is serverless — the app is on Vercel, the
database is Supabase, the Freshdesk and Lark syncs are GitHub Actions. This
directory is for the work that genuinely cannot be.

| | Why it cannot be serverless |
|---|---|
| **brain-sync** (Laravel) | That MySQL server whitelists source IPs. A GitHub Actions runner gets a fresh one out of most of Azure on every run, and was refused outright: `Host '64.236.134.56' is not allowed to connect to this MariaDB server`. **A stable IP is the actual product of this box.** |
| **the 16.D.5 worker** *(not built yet)* | Vercel's ceiling is 120s, measured from a real `Vercel Runtime Timeout Error`. Task-lane work runs for minutes. |

## What changed on 2026-08-28, and why most of this file was rewritten

This directory was written on 2026-08-15 for a **fresh, dedicated DigitalOcean
droplet running n8n, Dify and the syncs**. All three premises are now wrong:

- **n8n is retired** (§3.4). Its workflows moved to GitHub Actions.
- **Dify has not been triggered.** It is a Phase G item — *"on trigger only,
  never ahead"* — waiting on a department with a genuinely multi-step workflow.
  The old sizing section here specified 8 GB / 4 vCPU on Dify's account, which
  sized a machine for software nobody has been asked to run.
- **The box is not fresh and not dedicated.** It is an existing 6 vCPU / 12 GB
  VPS that already runs **Coolify and an unrelated project**.

That last one is the constraint everything else here now bends around.

## The rules that come from sharing the host

**1. Nothing here publishes a port.** `brain-sync` dials out to Laravel's
MySQL; the worker will poll a queue table in Supabase. Neither listens. So
there is no domain to route, no certificate to obtain, and nothing to contend
with Coolify's proxy over. The old `caddy` service bound `80:80` and `443:443`
and has been removed — starting it as written would have fought Coolify's own
proxy and taken down the other project.

If a service here ever needs `ports:`, stop and re-read this section. That
property is what makes sharing the host safe.

**2. Nothing in the question lane moves here.** ADR §15.2 rejected *"everything
on one VPS"* because it puts the ~95% of traffic that is questions behind a
single point of failure. If this box dies, queued work stalls and MIRA keeps
answering from Vercel. Sharing a host with an unrelated project is acceptable
**because** of that, and stops being acceptable the moment something
user-facing lands here.

**3. `bootstrap.sh` has been deleted, and it is worth knowing what it did.**
It provisioned a bare Ubuntu box, and two of its steps are destructive to
anything already running on a host:

- `ufw --force reset` wipes every firewall rule and re-adds only 22/80/443 —
  removing Coolify's own dashboard port and any port the other project
  publishes. Silently, from a script whose name sounds harmless.
- `apt-get install docker-ce` on a host where Docker is already installed can
  upgrade and restart the daemon, bouncing every container on the box.

It was removed rather than guarded because it could only fail or be dangerous:
it hard-requires a `.env` of settings for `caddy` and `n8n`, both of which are
gone from the compose file, so on any host it either dies on a missing file or
gets past that check and reconfigures the machine. `.env.example` went with it
— the compose file now interpolates no variables at all.

Git history keeps both if a genuinely dedicated box is ever provisioned, but
it would need rewriting for the current stack rather than re-running.

**4. Set container limits.** They do not stop the kernel's OOM killer choosing
a victim by footprint, but they stop this stack being the reason it has to
choose. `brain-sync` is capped at 768 MB and 1 CPU.

## Standing it up on the shared host

Everything `bootstrap.sh` would have provisioned — Docker, Compose — is
already present. What remains:

```bash
git clone https://github.com/rupashverz/verz-company-brain-v2--MIRA2.0.git /opt/verz-brain
cd /opt/verz-brain/infra/vps
cp sync.env.example sync.env && chmod 600 sync.env   # then fill it in
docker compose --profile manual build brain-sync
```

Then the cron entry — see `crontab.example`, and substitute `__COMPOSE_DIR__`.

**The IP still has to be whitelisted** on the Laravel MySQL host before any of
this works. That is R5, and no amount of local configuration substitutes for
it: the sync will simply be refused.

## Running and checking things

```bash
# a sync, by hand — the same line cron runs
docker compose run --rm brain-sync node scripts/sync-laravel.mjs

# what the scheduled runs did
tail -f /var/log/verz-brain-sync.log

# what is actually scheduled
cat /etc/cron.d/verz-brain-sync

# reconcile against the source after any sync change
docker compose run --rm brain-sync node scripts/reconcile-laravel.mjs
```

`docker compose run --rm` rather than a long-running scheduler container: cron
owns the logging and the failure mail, nothing holds a MySQL connection open
between runs, and the manual command above is identical to the scheduled one.

## What this box does *not* do, stated plainly

**The Lark sync is not scheduled here, and no longer needs to be.** An earlier
version of this file said it *could* not be — that `sync-lark.mjs` needed a
user OAuth token in an OS keychain a container does not have. That was true
when written and is **stale now**: `--as bot` mints a tenant token from the app
secret with no user session, `base:record:read` was subsequently applied, and
the sync runs on GitHub Actions on a schedule. Running it here as well would
double-sync — two writers, same tables, no coordination — so its cron line has
been removed rather than left commented out.

Still true and worth keeping: the bot identity holds `base:record:read` and
nothing else. `base:table:read` remains unapplied, so `base +table-list` and
its authoritative `records_count` are unavailable to anything running as the
bot.

**Freshdesk stays in GitHub Actions.** It works there and needs no fixed IP.
Run it in one place — two syncs writing at once race on the same
read-then-write client resolution.

**No TLS, no reverse proxy, no inbound anything.** See rule 1.

## Backups

There is nothing here to back up, and that is deliberate.

The old version of this section listed n8n's database and Caddy's
certificates. Both services are gone. What remains is a one-shot container
built from this repo and a `sync.env` file — the image is reproducible from
git, and the secrets are re-enterable from the same place they came from.

**No client data lives on this box.** It passes through `brain-sync` on its way
from Laravel to Supabase, which has its own backups. The realistic loss from
this machine burning down is an afternoon of re-provisioning, and that is the
correct amount of loss for a machine shared with somebody else's project.
