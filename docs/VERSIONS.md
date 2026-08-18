# Versions and rollback

Plain-language runbook. If Rupash says "roll back to Version 2.0", this file
alone is enough to do it correctly — no need to ask him which database or
which files.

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
| **Snapshot location** | the `v2.0.0/` folder inside that commit — a dedicated copy, separate from `current/`, which the nightly backup overwrites every day and would otherwise carry this data away |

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

**3. Restore table by table**, respecting foreign keys — parents before
children (roughly: `clients` → `websites`/`contacts` → `maintenance_plans`/
`service_lines`/`tickets` → everything else). There is no restore script in
this repo yet; write one before running this for real, using the existing
`backup-database.mjs` as the template for Supabase auth and pagination style.
The shape is: for each table, `truncate <table> cascade;` then read its
`.ndjson` file line by line and `upsert` each row through the service-role
client, in the same dependency order as above.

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
  just `current/`) inside a commit on the `backups` branch, then tag that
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
