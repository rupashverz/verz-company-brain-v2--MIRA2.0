# Versions and rollback

Plain-language runbook. If Rupash says "roll back to Version 2.0", this file
alone is enough to do it correctly — no need to ask him which database or
which files.

---

## Version 3.0 — taken 2026-08-19, before the next architecture work

The baseline after site health became a working system running against real
client sites, and before the next round of architecture changes begins.

| | |
|---|---|
| **Code tag** | `v3.0.0`, on `main` |
| **Code commit** | `ee644fa142a3cfe3619ffc188e62b2d5d151b221` |
| **Schema baseline** | migration `0085_form_check_runs.sql` — the last one applied at the time of the tag |
| **Database tag** | `v3.0.0-db`, on the `backups` branch |
| **Database commit** | `dee43e20ecd254a246f38b36c614c2ff29e21379` |
| **Database snapshot** | 56,033 rows across 51 tables, taken 2026-08-19T09:45:14Z |
| **Snapshot location** | the `v3.0.0/` folder inside that commit — a dedicated copy, separate from `nightly/`, which the 01:00 SGT backup overwrites every day |

The manifest (`v3.0.0/manifest.json`) records `git_tag: "v3.0.0"` and
`git_commit: "ee644fa…"`, read from the code repo at backup time rather than
typed in, so the two cannot silently drift apart. Verified after taking it:
they match.

### What v3.0 contains that v2.0 did not

- **Atomic write+audit for every admin mutation** (0076–0079), and the
  `audit_logs.entity_id` fix — that column was `uuid` and had been fed
  non-uuid keys since the project began, so nine tables had recorded *nothing*
  while appearing to have an audit trail.
- **RLS on seven tables that were publicly readable** (0080), including
  `assistant_prompt_versions` and `tool_calls`.
- **Site health rebuilt into a working system**: CAPTCHA-exempt form
  submission on sites Verz controls, per-site monitoring keys (0081–0082),
  subdirectory installs treated as their own sites, and per-site and per-form
  history (0084–0085).
- **Console**: column visibility, saved views, DD-MM-YYYY dates and Singapore
  times throughout.

### ⚠️ One thing this snapshot deliberately does NOT contain

`site_monitor_keys` is **excluded by design** (see `NEVER_BACKED_UP` in
`apps/web/scripts/backup-database.mjs`). It holds the per-site keys that let
the health monitor past a client site's CAPTCHA, and this branch is committed
to git — a secret written here would be in history permanently, on every
clone, and could not be removed by deleting the row later.

They are **regenerable**, which is what makes the exclusion safe rather than a
gap. After restoring data from this snapshot:

1. Open **Platform → Site health**, and for each watched site press
   **Generate key**.
2. Paste the line it gives you into that site's `wp-config.php`, replacing the
   old `VERZ_HEALTH_SECRET`.
3. Press **Check this site's setup** — it reports Ready, Partly ready, or Not
   ready with the real reason.

Until that is done, protected forms report as *protected and skipped*, which
is not counted as a failure. Nothing else breaks.

### Rolling back to Version 3.0

**Code only** — the usual case, when new code misbehaves and the data is fine:

```bash
git checkout main
git revert --no-commit <bad-sha>..HEAD    # keeps history; safer than reset
git commit -m "Revert to v3.0.0 behaviour"
git push origin main
```

Confirm the deploy actually happened, which is not the same as the push
succeeding:

```bash
gh api repos/rupashverz/verz-company-brain/commits/$(git rev-parse HEAD)/status --jq .state
```

**Code and database together** — the heavier case. Read the two sections below
("Which kind of rollback do you actually need?") before running anything; a
data restore is not reversible and the schema must be moved back first if any
migration after `0085` has been applied.

```bash
git fetch origin backups
git worktree add ../restore-v3 v3.0.0-db   # the snapshot, read-only
ls ../restore-v3/v3.0.0/                   # 51 ndjson files + manifest.json
```

---

## Version 2.0 — taken 2026-08-18, before the architecture work

The baseline before roadmap [§15](ROADMAP.md#15-platform-architecture--agent--channel--reasoner--model-separation--approved-by-rupash-2026-08-19)
(the Agent/Channel/Reasoner/Model separation in
[`ARCHITECTURE_REVIEW.md`](ARCHITECTURE_REVIEW.md)) began.

| | |
|---|---|
| **Code tag** | `v2.0.0`, on `main` |
| **Code commit** | `54c9a737213303760f5bae74534eb08217243923` |
| **Schema baseline** | migration `0074_verz_staff_contacts.sql` — the last one applied at the time of the tag |
| **Database tag** | `v2.0.0-db`, on the `backups` branch |
| **Database commit** | `b715072f72bfe75106bbdd05857227b29a72bd75` |
| **Database snapshot** | 55,674 rows across 46 tables, taken 2026-08-18T17:02:32Z |
| **Snapshot location** | the `v2.0.0/` folder inside that commit — a dedicated copy, separate from `nightly/`, which the 01:00 SGT backup overwrites every day and would otherwise carry this data away |

Both tags point at content that agrees with each other: the database manifest
(`v2.0.0/manifest.json` in the database commit) records `git_tag: "v2.0.0"` and
`git_commit: "54c9a73…"`, read directly from the code repo at backup time — not
typed in by hand, so the two cannot silently drift apart.

---

## Which kind of rollback do you actually need?

**Two different situations, two different answers. Work out which one you're
in before running anything.**

### "The new code is misbehaving, but the data is fine"

This is the expected case. Every one of the 25 steps in §15 was designed to be
reversible on its own — nullable columns, no drops until the same commit that
replaces what was dropped, defaults that keep old behaviour unless something new
is deliberately turned on. **A single `git revert` of the offending commit is
normally the whole fix.** The database does not need touching.

```bash
# find the commit that introduced the problem, then:
git revert <that-commit-sha>
git push origin main
```

If several steps landed and it's unclear which one is at fault, reverting back
to the tag is safe and clean, because nothing after it was destructive by
design:

```bash
git checkout main
git revert --no-commit v2.0.0..HEAD
git commit -m "Revert to v2.0.0 — <reason>"
git push origin main
```

Redeploy happens automatically on push (Vercel is wired to `main`).

### "The data itself is wrong or has been lost" — the rare, heavier case

Only reach for this if real rows were corrupted or deleted — not for a code bug.
**This is destructive and needs Rupash's explicit go-ahead first**: restoring
the database discards any real client data written *after* the v2.0.0 snapshot
(merges, syncs, new tickets, new conversations — everything since
2026-08-18T17:02:32Z).

Full procedure:

**1. Roll the code back first** (see above), so the schema the restored data
lands into is the one it was written for.

**2. Pull the snapshot out of the backups branch:**

```bash
git fetch origin backups
git worktree add /tmp/restore-v2 v2.0.0-db
ls /tmp/restore-v2/v2.0.0/     # one .ndjson file per table, plus manifest.json
```

> **THREE DEFECTS IN THE PROCEDURE BELOW, FOUND 2026-08-28 (R25). Read this
> before following it, because each one fails in the middle of a restore.**
>
> 1. **The tags in step 2 do not exist on v2's remote.** `git ls-remote --tags
>    origin` returns empty while `--heads` correctly lists `backups` and
>    `main` — `v2.0.0-db` and `v3.0.0-db` are **v1's** tags, resolvable in a
>    long-lived working copy only because the v1 upstream happens to be
>    fetched. `git ls-tree origin/backups` on v2 shows **only `nightly/`**;
>    the `v2.0.0/` and `v3.0.0/` folders this document tells you to `ls` are
>    not there. On a clean clone step 2 fails with "unknown revision".
> 2. **`truncate` cannot restore `audit_logs`.** Migration 0060 revokes
>    `update, delete, truncate` on it from `service_role` and adds a
>    `before update or delete` trigger that raises unconditionally. The
>    upsert half is blocked twice over, since a conflicting upsert becomes an
>    UPDATE. `connection_runs` (0065) is the same. Both are append-only *by
>    design* — "fix a wrong entry with a new entry" — so a restore has to
>    decide explicitly what it means to restore them.
> 3. **The dependency order is wrong.** `clients.account_manager_id`
>    references `employees(id)` (0001), so **employees precedes clients**, not
>    "everything else". And `clients.parent_account_id` self-references
>    `clients(id)`: measured on the real file, 27 of 3,486 rows carry a parent
>    and **17 of those point at a row appearing later in the same file**,
>    because the dump orders by `id.asc` on random UUIDs. No FK in this schema
>    is `DEFERRABLE`, so a single-pass line-by-line load throws.
>
> Two further things the procedure does not mention and a restorer needs:
> **10 generated columns across 9 tables are present in the ndjson** (PostgREST
> `select=*` returns them) and cannot be inserted — strip them by querying
> `information_schema.columns` for `is_generated <> 'NEVER'`, never by a
> hardcoded list. And an **upsert rewrites `updated_at` on every row it
> touches** via `trg_set_updated_at`, so the data comes back with every
> modification timestamp reset to the restore time — invisible to a row-count
> check.
>
> `npm run verify:backup` now checks the cheap half of all this automatically:
> that the published file is internally consistent and its table list is
> explainable. It is explicitly **not** a restore test and says so when it runs.

**3. Restore table by table**, respecting foreign keys — parents before
children. The correct rough order is `employees` → `clients` →
`websites`/`contacts` → `maintenance_plans`/`service_lines`/`tickets` →
everything else, with `clients` loaded in two passes for its self-reference.
There is no restore script in this repo yet; write one before running this for
real, using the existing `backup-database.mjs` as the template for Supabase
auth and pagination style. The shape is: for each table, `truncate <table>
cascade;` — **except the append-only tables named above** — then read its
`.ndjson` file line by line and `upsert` each row through the service-role
client, in the dependency order above.

**4. Verify before declaring it done** — run `npm run verify` (from
`apps/web`) and spot-check row counts against `manifest.json`'s `tables[].written`
figures. Do not assume the restore worked; check it the way every sync script in
this repo checks itself.

---

## Tagging convention, so this doesn't need re-deriving next time

- **Code**: `git tag -a vX.Y.0 -m "…"` on `main`, pushed with `git push origin vX.Y.0`.
- **Database**: run `node scripts/backup-database.mjs --out <path>` *after* the
  code tag exists, so the manifest's `git describe` picks it up automatically.
  Copy the result into a **dedicated, uniquely-named folder** (`vX.Y.0/`, not
  just `nightly/`) inside a commit on the `backups` branch, then tag that
  specific commit `vX.Y.0-db`.
- Record both in the table at the top of this file. One entry per version,
  newest first.

---

## Version 1.0 — the first tag, before this file existed

| | |
|---|---|
| **Code tag** | `v1.0.0` |
| **Code commit** | `58f4776342b8bfdcd241a62a006896be9d4aa37a` |
| **Database tag** | none found on the `backups` branch — the database side of this convention was not yet in place |
