# Handover: Verz Company Brain v2 (MIRA 2.0)

Written 7 December 2026, from Rupash's Mac, before the work moves elsewhere.
Nothing is being copied from that machine. **This repository is the whole
handover.**

## If you are a new session, do this first

1. Read this file.
2. Read [`CLAUDE.md`](CLAUDE.md). It holds the decisions and traps. Its block
   "YOU ARE IN v2.0" explains that most IDs further down are v1's.
3. Re-check section 1 below. It is a snapshot with a date on it, not a fact
   about today.
4. Set up the machine (section 3) before running anything.

Ask Rupash what the task is. Do not start on the open list unprompted.

## 1. State on 7 December 2026

### Broken now

| What | Detail | Fix |
|---|---|---|
| **Every GitHub Actions job is refused** | GitHub says "recent account payments have failed or your spending limit needs to be increased". No backup, sync, digest report, uptime or live-site check has run since the night of 6 Dec. It also happened 7 to 10 Nov | Account `rupashverz`, Settings, Billing and plans. Then run the missed workflows by hand, **one at a time**: several at once hit Lark's rate limit |
| **Laravel sync has missed nights** | Last recorded run: 5 Dec 02:45 SGT. Nothing for 6 or 7 Dec, and earlier gaps (nights of 12 and 14 Nov, 1 and 3 Dec). Cause unknown | On the cPanel host: `tail -40 ~/brain-sync/logs/laravel-sync.log` and `crontab -l` |
| **Weekly model benchmark** | Has failed since 18 Oct. The repo has no `BRAIN_URL` or `BRAIN_SERVICE_TOKEN` Actions secret. The script's v1 fallback is already removed | Add both secrets, then run the workflow by hand |

### Last known good

- App: `https://verz-company-brain-v2.vercel.app` answered with its login redirect.
- Backup: "Backup 2026-12-05" on the `backups` branch.
- Freshdesk, Lark Base, Lark Wiki sync: ok, 6 Dec 00:4x UTC.
- Staff directory sync: ok, 5 Dec 23:26 UTC. Live-site checks: ok, 6 Dec 02:32 UTC.

### Changed in November (older documents may not say so)

- **The Laravel sync moved from the VPS to the Laravel cPanel host.** See
  [`infra/cpanel/README.md`](infra/cpanel/README.md).
- **The VPS is being retired.** No VPS sync has been recorded since 25 Nov, and
  SSH could not reach it on 7 Dec. Rupash said Verz OS v2.0 on that box is not
  needed.
- **The console's "Test connection" and "Run sync now" buttons need the VPS
  worker.** Without it they queue a job that nothing claims. Last used 1 Sep.
- The GitHub repo was renamed to `rupashverz/verz-company-brain-v2--MIRA2.0`.
- The Lark Wiki sync is now ON (repository variable `LARK_WIKI_SYNC=1`).

## 2. Where everything lives

| Piece | Where |
|---|---|
| Code | GitHub `rupashverz/verz-company-brain-v2--MIRA2.0` (private) |
| Web app | Vercel project `verz-company-brain-v2`, team `verz-ai`. A push to `main` deploys. Root Directory is `apps/web` |
| Database | Supabase `jevlmkmfchxuwpuehmgy`, Singapore |
| Chat | Lark app "MIRA 2.0", `cli_aa0cc727d379ded2` |
| Scheduled jobs | `.github/workflows/` (times below) |
| Laravel sync | cron on the Laravel cPanel host, user `seove573369`, `~/brain-sync` |
| Database backups | `backups` branch, folder `nightly/`. Restore notes: [`docs/VERSIONS.md`](docs/VERSIONS.md) |

| Job | Scheduled (Singapore) | GitHub often starts it hours late |
|---|---|---|
| Daily backup | 01:00 | |
| Staff directory sync | 01:30 | |
| Laravel sync (cPanel, not GitHub) | 02:45 | runs on time |
| Freshdesk + Lark sync | 03:00 | |
| Live-site checks | 05:30 | |
| Sync report | 06:30 | |
| Daily digest | 08:30 | |
| Adoption review | Mon 09:00 | |
| Model benchmark | Sun 10:00 | |
| Uptime | every 15 minutes | |

**v1 is a separate, live system** (`rupashverz/verz-company-brain`, Supabase
`ykrlztftkfzpgulyulgk`). Never write to it from this repo.

## 3. Setting up a new machine

```bash
git clone https://github.com/rupashverz/verz-company-brain-v2--MIRA2.0.git verz-company-brain-v2
```

Then, inside the clone:

```bash
sh scripts/hooks/install.sh
```

```bash
git config user.name rupashverz && git config user.email 87367518+rupashverz@users.noreply.github.com
```

Vercel refuses to build a commit by any other author, and says so only in the
commit status.

```bash
cd apps/web && npm install
```

- **Node 22 or newer** (CI uses it; Node 20 will not work).
- **GitHub CLI:** sign in as `rupashverz`. Check `gh auth status` before every
  session: a "Repository not found" usually means another account is active.
  Name the repo with `-R` on anything that writes.
- **Dev server:** `.claude/launch.json` has `brain-v2` on port 3001.

### Recreate `apps/web/.env.local`

It is not in git, on purpose. Never commit it. No quotes around values.

| Keys | Where the value comes from |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase dashboard, project API settings |
| `SUPABASE_DB_PASSWORD` | Password manager, or reset in Supabase |
| `LARK_APP_ID`, `LARK_APP_SECRET`, `LARK_VERIFICATION_TOKEN`, `LARK_ENCRYPT_KEY` | Lark developer console, app MIRA 2.0 |
| `LARK_SHEET_TOKEN`, `LARK_SHEET_ID`, `LARK_CLI_PROFILE` | The renewals sheet URL; your own `lark-cli` setup |
| `MIRA_DM_ALLOWED_OPEN_IDS` | Rupash's `lark_open_id` in the `employees` table. It differs per Lark app |
| `MOONSHOT_API_KEY`, `MOONSHOT_BASE_URL`, `OPENROUTER_API_KEY`, `OPENROUTER_BASE_URL`, `ANTHROPIC_API_KEY` | Each provider's console |
| `FRESHDESK_DOMAIN`, `FRESHDESK_API_KEY` | Freshdesk profile settings |
| `LARAVEL_DB_HOST`, `LARAVEL_DB_PORT`, `LARAVEL_DB_NAME`, `LARAVEL_DB_USER`, `LARAVEL_DB_PASSWORD` | cPanel; a working copy is in `~/brain-sync/.env.local` there (host is `127.0.0.1` only on that box) |
| `BRAIN_SERVICE_TOKEN`, `FRESHDESK_WEBHOOK_SECRET`, `LARK_BASE_WEBHOOK_SECRET`, `DIFY_KNOWLEDGE_API_KEY` | Our own secrets. Must match what Vercel holds |
| `BRAIN_URL`, `BRAIN_BASE_URL`, `BRAIN_API_BASE_URL` | All three: `https://verz-company-brain-v2.vercel.app`. **Without them some scripts test v1** |
| `BRAIN_REASONER`, `BRAIN_LLM_PROVIDER`, `BRAIN_ALLOWED_EMAIL_DOMAINS`, `NEXT_PUBLIC_ASSISTANT_NAME` | Plain settings; copy from Vercel |

`vercel env pull` fetches the non-sensitive ones. Sensitive ones cannot be read
back. If a secret is rotated, change it in **every** holder: Vercel, GitHub
Actions secrets, and the cPanel `.env.local`.

## 4. How to check things

| Question | Command (in `apps/web`) |
|---|---|
| Is Lark wired up? Run this before diagnosing anything Lark | `npm run lark:doctor` |
| Will CI pass? | `npm run verify` |
| Quick offline gate (the push hook runs it) | `npm run gate:push` |
| Are the roadmap and blueprint current? | `npm run docs:check` |

For CI results, ask the commit, not the run list:
`gh api repos/rupashverz/verz-company-brain-v2--MIRA2.0/commits/<full-sha>/check-runs`.

## 5. Rules for working with Rupash

- Finish by updating `docs/ROADMAP.md` (then `npm run roadmap:build`) and, if it
  changed, `apps/web/content/architecture.html`.
- Run commands yourself rather than handing him steps. Verify by running, not by
  reading. When he must act, give numbered steps and say where each value comes
  from.
- Plain, structured answers: the point first. Recommend; do not list options.
- No em dashes in anything published under his name.
- Nothing is ever written back to Laravel, the Lark Base or Freshdesk records.

## 6. Traps not written down elsewhere

- **A new Supabase table can ship with row-level security off** and be readable
  with the public anon key. Enable RLS in the same migration. On a blocked table
  a count query returns `0` with no error, so check the count, not the error.
- **Migrations are applied by hand** (`supabase db push`), never by deploy.
- **A Lark `open_id` belongs to one app.** Changing apps invalidates all of them.
- **A new Supabase project needs Auth URL settings set by hand.**
- **`.git/hooks` is not cloned.** Without section 3's install step there is no
  protection against pushing to v1.

## 7. Open items

1. Fix GitHub billing (section 1).
2. Find why the cPanel sync skips nights.
3. Add `BRAIN_URL` and `BRAIN_SERVICE_TOKEN` secrets; confirm the benchmark and
   the new Lark rate-limit retry on a real run. Neither has run for real yet.
4. **Rotate the Supabase service-role key.** It and the Laravel DB password
   appeared in a screenshot pasted into a chat in early November. Rupash chose
   not to change the password; the key was never decided.
5. After the VPS is deleted: remove `194.233.66.89` from cPanel "Remote MySQL",
   and either delete the two console buttons or give the worker a new home.
6. Before deleting the VPS, confirm nothing else is needed: it also hosted a
   different project (`verzbrain-activepieces`) and a Coolify `docs-site` app.
7. `.github/workflows/daily-backup.yml` still says the repo is public. It is
   private. The backups hold real client data, so keep it that way.

## 8. What stays behind on the old Mac

None of this is needed to run the system, but know it exists.

- **`seove573369_digitalverz_newdb.sql`**, one folder above the repo: a full
  Laravel dump containing real client passwords. **Delete it** before the Mac is
  passed on. Never commit it.
- `apps/web/.env.local`: save it to a password manager, or recreate it as above.
- Other files one folder up (programme plan `.docx`, logos, notes, an older
  `HANDOVER.md`, the v1 checkout). Not reviewed for this handover.
- Git-ignored `*-report.json` and `*-review.json` files (client data, rebuilt by
  the scripts).
- `.claude/worktrees/` (about 280 MB of old folders, not registered git
  worktrees; contents not reviewed).
- The `lark-cli` login and the VPS SSH key.
