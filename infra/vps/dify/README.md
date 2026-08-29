# Dify on the shared VPS

Installed 2026-08-29, **on Rupash's explicit instruction and ahead of its
trigger.** Phase G's condition for Dify is *"a department has a genuinely
multi-step workflow"*, and there is not one. So this is a working orchestrator
that **nothing currently calls**, and that is the accurate description of it
rather than a caveat on the end.

Read that as the reason to check `docker stats` occasionally, not as a reason
to distrust the install: it is healthy, capped, and unreachable from outside.

## What is running, and where

| | |
|---|---|
| Version | **1.4.0**, pinned — cloned at that tag, not `main` |
| Path | `/opt/verz-dify/dify` (upstream, untouched) |
| Compose project | `docker` (Dify's own directory name) |
| Services | 10: `api worker web db redis nginx weaviate plugin_daemon sandbox ssrf_proxy` |
| Reachable at | `127.0.0.1:8090` **only** |
| Idle footprint | ~900 MB measured, against a ~3.7 GB ceiling |

## Getting to it

There is no public URL and that is deliberate. Tunnel:

```bash
ssh -L 8090:127.0.0.1:8090 verz-vps
```

then open `http://localhost:8090`. First visit asks you to create the admin
account; nobody has, so **that is still open and anyone with the tunnel can
claim it** — see the roadblock in the roadmap.

## The two things that keep it safe here

Both live in `docker-compose.override.yaml` in this directory, copied to
`/opt/verz-dify/dify/docker/`. Dify's own compose file is **not edited**, so
the pinned release can be diffed against upstream and upgraded cleanly.

**It cannot reach the internet.** This host has no firewall, and Docker writes
its own iptables rules, so publishing a port *is* the exposure. Dify ships
nginx on `0.0.0.0`. The override rebinds it to `127.0.0.1` — and uses
`!override` rather than a plain mapping, which matters: compose **merges**
`ports`, so an ordinary override would have ADDED the localhost binding
alongside the public one and `docker ps` would have shown the safe one first.
Verified after starting with `ss -tlnp`: one listener, `127.0.0.1:8090`.

**It cannot starve the other project.** Every one of the pre-existing
containers — Coolify and its apps — runs with **no memory limit**, so each can
grow into the whole box. Dify therefore runs under per-service `mem_limit`
totalling ~3.7 GB of the 6.9 GB that was free, leaving ~3.2 GB plus 2 GB of
swap for what was here first. A container that hits its limit is killed and
restarted alone, instead of the kernel picking an OOM victim that might be
Coolify's Postgres.

## Credentials

`.env` is derived from `.env.example`, whose secrets are published defaults
(`difyai123456` and friends). `harden-env.sh` in this directory rotates every
credential belonging to a service that actually starts — Postgres, Redis **and
the Celery broker URL that embeds the Redis password**, Weaviate, and the Flask
`SECRET_KEY`. It is idempotent and keeps a one-time `.env.orig`.

It deliberately leaves the defaults for Qdrant, PGVector, Relyt, OceanBase and
Chroma, because `VECTOR_STORE=weaviate` and none of those services start.
Rewriting credentials for services that do not exist produces a file that looks
fully hardened while nothing changed. **If the vector store is ever switched,
run the script again with the new store's keys added to its list.**

## Verifying it after any change

```bash
ssh verz-vps 'cd /opt/verz-dify/dify/docker && docker compose ps'
ssh verz-vps 'ss -tlnp | grep 8090'                      # must be 127.0.0.1 only
ssh verz-vps 'docker ps --filter health=unhealthy'        # must be empty
ssh verz-vps 'free -m'                                    # available should stay >2 GB
```

`/opt/verz-dify/baseline-containers.txt` holds the 17 containers that were
running before this was installed. Comparing against it is how "did I disturb
the other project" gets answered with a list rather than an impression.

## What it is NOT wired to, and must not be

CLAUDE.md's one architectural rule: *never wire two external tools directly to
each other.* When Dify is eventually used, it consumes this repo's own
endpoints — `POST /api/knowledge/retrieval` for SOPs (already built, and
`docs/DIFY_SETUP.md` carries the `score_threshold` that must be 0) and
`POST /api/brain/ask` for reasoning. It does not get Supabase credentials,
Lark credentials, or Freshdesk credentials, ever.
