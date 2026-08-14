# The VPS

Everything in this programme is serverless except three things. This is where
those three live.

| | Why it cannot be serverless |
|---|---|
| **brain-sync** | The Laravel MySQL server whitelists source IPs. A GitHub Actions runner gets a fresh one out of most of Azure on every run, and was refused outright: `Host '64.236.134.56' is not allowed to connect to this MariaDB server`. **A stable IP is the actual product of this box.** |
| **n8n** | Scheduled workflows and a webhook endpoint need something always on. |
| **Dify** | Phase 4+ reasoning. Self-hosted by design, so Verz's data never leaves infrastructure Verz controls. **Needs the paid instance — see sizing below.** |

---

## Sizing, and choosing where to run it

Nothing here is provider-specific — it is Ubuntu, Docker Compose and cron. Any
of the options below runs it unchanged. What differs is only how big a box the
free period gets you, and that decides whether **Dify** fits.

**The number that decides everything: Dify's own README requires
`CPU >= 2 Core, RAM >= 4 GiB`,** and that is a floor for a roughly nine-service
stack, not a comfortable figure. Below it Dify does not start — it is not a
question of being slow. n8n, Caddy and the syncs are far lighter and fit
almost anywhere.

So the free offers split into two kinds, and the distinction matters more than
the headline number:

**Spec-locked trials** give you a fixed, small machine for a long time.
Alibaba's individual ECS trial is 1 core / 1 GB for 12 months, or 2 core / 2 GB
for 3 months. Both are **below Dify's minimum**, so this kind of trial can
carry n8n and the syncs — the half that needs the fixed IP — but never Dify.

**Credit-based trials** give you a budget and let you size the machine
yourself, which is the only way to run Dify for free:

| | Credit | Window | Singapore | 8 GB box fits? |
|---|---|---|---|---|
| **DigitalOcean** | $200 | 60 days | SGP1 | Yes — $48/mo droplet, ~$96 for the window |
| **Google Cloud** | $300 | 90 days | asia-southeast1 | Yes, with the longest runway |
| **Vultr** | up to $300 | 30 days | Singapore | Yes, but only a month |
| **Linode** | $100 | 60 days | Singapore | Tight at 8 GB; fine at 4 GB |

**Chosen, 2026-08-15: DigitalOcean.** 60 days is enough to get Dify genuinely
evaluated rather than merely installed, an 8 GB droplet costs well under the
credit, the Singapore region is one dropdown, and a droplet's public IP is
stable for its lifetime — no separate reserved-IP resource to remember, which
matters because that IP is what goes in the cPanel whitelist. Everything in
this directory assumes exactly this shape: Ubuntu 24.04 + Docker + ufw.

**Google Cloud** if the longest free window matters more than simplicity: $300
over 90 days, same Singapore region. The cost is setup — VPC firewall rules,
and a static external IP is a separate resource you must reserve or the
address changes on stop/start.

Whichever you pick, size it **4 vCPU / 8 GB**. 4 GB technically clears Dify's
minimum and then leaves nothing for n8n, Postgres and a sync container that
briefly loads several thousand rows.

**If you deliberately start small** — a 1 GB box for n8n and the syncs, adding
Dify later — that works too, and `bootstrap.sh` creates a 2 GB swapfile
automatically on anything under 2 GB. Without it the 02:15 sync spike triggers
the OOM killer, which tends to kill n8n rather than the sync that caused the
spike, so the symptom appears hours later as "the digest stopped posting".

### Two things to get right at creation time, on any provider

- **Region: Singapore.** Next to Supabase, and on a spec-locked trial the
  region is usually fixed when you claim it.
- **A stable public IP.** This is the entire reason the box exists. On
  DigitalOcean the droplet's IP qualifies; on Google Cloud and Alibaba you
  must reserve a static IP / bind an Elastic IP explicitly. If the address
  changes, the Laravel sync starts failing exactly as it did on GitHub's
  runners, and the error reads as a database problem rather than a
  networking one.

**Migrating later is cheap** — clone the repo, fill in two env files, run
`bootstrap.sh`. The one thing that must follow you is the whitelisted IP, so
update cPanel → Remote MySQL when you move.

**Two DNS records**, both A records pointing at the server's IP, created
**before** the first `docker compose up`:

```
n8n.verzdesign.com   ->  <server ip>
ai.verzdesign.com    ->  <server ip>
```

Caddy asks Let's Encrypt for certificates the moment it starts. If the
records are not live, the challenge fails and Caddy retries on a backoff that
looks like a hang rather than an error.

**One cPanel change.** Add the server's IP under **Remote MySQL** on the
Laravel host. Without it the Laravel sync fails on this box exactly as it
did on GitHub's runners, and the main reason for the server is unrealised.

---

## Standing it up

```bash
git clone https://github.com/rupashverz/verz-company-brain.git /opt/verz-brain
cd /opt/verz-brain/infra/vps
cp .env.example .env && cp sync.env.example sync.env
# fill both in — every secret marked GENERATE with: openssl rand -base64 32
sudo ./bootstrap.sh
```

`bootstrap.sh` installs Docker, sets the clock to Singapore, configures ufw
(22/80/443 only), enables unattended security upgrades, builds the sync image,
and installs the cron schedule and log rotation. It is re-runnable and it
**does not start anything** — starting is deliberate, and it checks your
config first so a missing value fails in five seconds rather than halfway
through a deploy.

Then:

```bash
docker compose up -d
docker compose logs -f caddy    # watch the certificate be issued
```

### Import the workflows

They are mounted read-only at `/workflows` inside the container:

```bash
docker compose exec n8n n8n import:workflow --separate --input=/workflows
```

Then open `https://n8n.verzdesign.com`, and for each workflow:

1. Create the two credentials (`automation/n8n/README.md` lists them) and
   select them on the nodes that need them.
2. **Execute once by hand before activating.** A scheduled workflow that has
   never been run is a workflow whose first run happens at 08:00 with nobody
   watching.
3. Activate.

### Point the Brain at n8n

In Vercel, set `N8N_WEBHOOK_BASE_URL=https://n8n.verzdesign.com/webhook` and
`N8N_WEBHOOK_SECRET` to the same value as the n8n Header Auth credential.
Until **both** are set the Freshdesk route deliberately skips the handoff and
logs why — it will not call n8n unauthenticated.

---

## Dify

**Stage 2 only.** Check you are on the paid instance first — `free -g` should
show at least 4, and Dify's own minimum is `CPU >= 2 Core, RAM >= 4 GiB`. On
the 1 GB trial box this section will fail partway through container startup,
which is a slow and confusing way to discover the box is too small.

Dify ships around nine services and its compose file changes between
releases. Copying it into this repo would mean running a stale fork of
someone else's deployment, so run theirs:

```bash
git clone https://github.com/langgenius/dify.git /opt/dify
cd /opt/dify/docker
cp .env.example .env
```

Two edits to that `.env` before starting:

```
EXPOSE_NGINX_PORT=8080
# Bind to loopback. Caddy reaches it via host.docker.internal; nothing else
# should be able to reach it at all. Dify's default exposes it on 0.0.0.0,
# where the firewall is then the only thing between the internet and an
# unauthenticated setup page.
NGINX_HOST=127.0.0.1
```

```bash
docker compose up -d
```

Configure it at `https://ai.verzdesign.com` — the first visitor sets the admin
account, so do that immediately rather than leaving it open.

Then follow `docs/DIFY_SETUP.md`, which covers the part that actually matters
architecturally: pointing Dify's knowledge at the Brain's own retrieval
endpoint so Verz's SOPs are never copied into Dify.

---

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

`docker compose run --rm` is used rather than a long-running scheduler
container: cron owns the logging and the failure mail, nothing holds a MySQL
connection open between runs, and the manual command above is identical to
the scheduled one.

---

## What this box does *not* do, stated plainly

**The Lark sync cannot be scheduled *yet*.** `sync-lark.mjs` runs lark-cli
under a *user* OAuth token cached in an OS keychain, and a container has
neither keychain nor browser. Its cron entry is present but commented out.

An earlier version of this file called the fix "a rewrite of the fetch
layer". That was wrong, and probing it settled the matter — lark-cli accepts
`--as bot`:

```
lark-cli base +record-list --base-token <production> --table-id <t> --as bot
-> {"identity":"bot","code":99991672,"missing_scopes":["base:record:read"]}
```

The request reached Lark's API and was rejected **purely on scope**, which
means `--as bot` already mints a tenant token from the app secret with no
user session involved. The fix is three steps: apply `base:record:read` in
the developer console, release a version, add `--as bot` to the sync's
arguments. Probably a fourth — adding the app as a collaborator on the Base
document, which Lark gates separately from API scopes; unverified, because
the scope check fails first.

**Freshdesk stays in GitHub Actions.** It works there and needs no fixed IP.
Its cron entry here is commented out. Run it in one place — two syncs writing
at once race on the same read-then-write client resolution.

---

## Backups

`docker compose` volumes hold n8n's database (workflows, credentials,
execution history) and Caddy's certificates. Dify's volumes hold its apps and
conversation history.

Neither holds client data — that lives in Supabase, which has its own
backups. So the realistic loss from this box burning down is the workflow
configuration, which is version-controlled in `automation/n8n/workflows/`,
and the credentials, which are re-enterable.

Worth a weekly `docker compose exec n8n-db pg_dump -U n8n n8n` to object
storage anyway, once there is more here than three workflows.
