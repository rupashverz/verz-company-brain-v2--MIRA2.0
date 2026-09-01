# Langfuse — trace viewing for the Company Brain

Roadmap 16.D.3. Installed and live on the VPS, 2026-09-01.

## How to open it

It is **not on the internet**, deliberately — see below. Reach it through an
SSH tunnel:

```bash
ssh -L 3100:127.0.0.1:3100 verz-vps
```

Then open <http://localhost:3100> and sign in.

- **Email:** `rupash@verzdesign.com`
- **Password:** generated at install, stored on the host at
  `/opt/verz-langfuse/.env` as `LANGFUSE_INIT_USER_PASSWORD` (mode 600).
  Read it with `ssh verz-vps 'grep PASSWORD /opt/verz-langfuse/.env'`, and
  change it in the UI when you first sign in.

The project is **Company Brain**, under the organisation **Verz**. Both were
created headlessly at first boot, so there was no browser setup step.

## What is in it

Every answered question, with the tool calls underneath it as spans:

- **Trace** — the question, the answer, and tags for `source` (human / eval /
  machine), channel and complexity, so human traffic can be filtered from test
  runs in one click.
- **Generation** — the model call, with tokens and **our** cost figure rather
  than one Langfuse derives itself, so this and `/admin` cannot disagree.
- **Spans** — each tool call, with its arguments, `result_rows`, duration, and
  an ERROR level when it failed. `result_rows` matters most: a tool that
  errored and one that returned nothing look identical from the answer and are
  different problems.

First load ingested **1,492 conversations and 1,418 tool calls**.

## Two design decisions worth knowing before changing anything

**It is fed by a pull job, not by the reasoner.** The obvious design is to call
Langfuse from `reasoner.ts` as each question is answered, and it cannot work
here: the reasoner runs on Vercel and this Langfuse binds `127.0.0.1` on the
VPS, so Vercel cannot reach it. Publishing Langfuse to make that possible is
the host-exposure decision that is still open (16.D.5.10), on a box with no
firewall — and Langfuse holds every question anyone has asked MIRA.

So `sync-traces.mjs` runs on the box, reads `ai_conversations` and `tool_calls`
from Supabase, and pushes in from inside the network. Nothing new is exposed,
the reasoner gains no dependency on an observability tool being up, and a
Langfuse outage cannot slow or fail a real answer. The cost is that traces are
**up to an hour late rather than live**, which for "what happened on that
question yesterday" is not a limitation.

**It is version 2, not 3, and that was a memory decision.** Measured before
installing: 11,960 MB total, 4,736 MB already committed as limits, and **16 of
the other project's containers run with no memory limit at all**. Langfuse v3
is six services including ClickHouse and wants 4–5 GB, which would leave almost
nothing for those sixteen to grow into — and the standing constraint on this
box is that the other project must not go down. v2 is two containers and
~1.2 GB. The honest cost: v2 is the legacy line and will stop receiving
updates. Revisit if this box gets more memory, or the other project moves off.

## Operating it

```bash
ssh verz-vps
cd /opt/verz-langfuse

docker compose ps                        # status
docker compose logs -f langfuse-server   # logs
docker compose run --rm trace-sync       # sync now, instead of waiting for :20
docker compose up -d                     # after changing the compose file
```

The sync runs hourly at **:20** via `/etc/cron.d/verz-langfuse-trace-sync`,
logging to `/var/log/verz-langfuse-sync.log`. It is **idempotent** — the trace
id is the conversation id and Langfuse upserts on it, so a missed hour, an
overlapping run or a re-run after a crash all converge on the same result.
Proven rather than assumed: re-running the full sync left the trace count at
1,493, not 2,986.

## The rules this stack must keep

Both are properties of sharing a host with somebody else's production, not
observations about today.

1. **Nothing here publishes a port to `0.0.0.0`.** This host has no firewall,
   and Docker writes its own iptables rules, so publishing IS the exposure
   rather than a step before it. `langfuse-server` binds `127.0.0.1:3100`;
   `langfuse-db` publishes nothing at all. Verified from outside the box after
   install: port 3100 refuses, and the same request through the tunnel returns
   200.
2. **Every service carries a `mem_limit`.** A container hitting its limit dies
   alone; an unlimited one takes whichever process asks for memory next, and
   that might belong to the other project.

## One thing that already went wrong here

The first healthcheck probed `127.0.0.1:3000` inside the container, and the
container reported **unhealthy for six minutes while the service was fine** —
4,402 events had just been ingested through it and read back. Langfuse v2 is a
Next.js standalone server and binds the interface named by `$HOSTNAME`, not
loopback, so port 3000 answers on the service name and refuses on 127.0.0.1
while the host mapping works throughout. The check now uses the service name.

A container falsely marked unhealthy is worse than one with no check: it trains
whoever looks to discount the column, and anything keyed on health acts on a
lie.
