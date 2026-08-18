# Sync runbook

Everything that reads a source system, verifies it, or repairs it — what to
run, in what order, and what each one guarantees.

All scripts live in `apps/web/scripts/` and are run with
`node apps/web/scripts/<name>.mjs` from the repo root.

---

## Scheduled vs manual

| Source | Automated? |
|---|---|
| **Freshdesk** | ✅ Nightly, 02:00 SGT — `.github/workflows/scheduled-sync.yml`. Also pushes in real time via Automation Rules |
| **Laravel** | ❌ Manual. The MySQL server whitelists IPs and GitHub runners have dynamic ones — needs a machine with a stable IP (the VPS) |
| **Lark** | ✅ Schedulable as of 2026-08-15. Runs `--as bot`, so it uses MIRA's app credentials rather than a personal OAuth token in someone's keychain. Needed `base:record:read` granted AND MIRA added as a collaborator on the Base — Lark gates the document separately from the API scope. Cron entry is live in `infra/vps/crontab.example`; needs the VPS |

A green scheduled run means "Freshdesk is fresh", not "everything is fresh".

## Routine: refresh the data

```
node apps/web/scripts/sync-laravel.mjs      # maintenance portal (MySQL, read-only)
node apps/web/scripts/sync-lark.mjs         # renewals Base (via lark-cli, user identity)
node apps/web/scripts/sync-freshdesk.mjs    # tickets (REST; also pushes in real time)
```

Each ends by running the 15 integrity checks automatically and exits
non-zero if any fail. All three are idempotent — a second run writes
nothing. That is verified, not assumed: run one twice and diff.

`--dry-run` on the first two reports what would change without writing.

---

## After changing a sync: reconcile against the source

```
node apps/web/scripts/reconcile-laravel.mjs
node apps/web/scripts/reconcile-lark.mjs
```

These read the source system and the Brain **independently** and compare
field by field, re-deriving every expected value from the raw source row.
They deliberately do NOT import the sync's mapping — a test that reuses the
transformation only proves the sync agrees with itself, which is exactly how
a one-day error on every date survived.

Both currently report: 0 missing, 0 extra, every field matching, no source
field dropped.

`reconcile-lark.mjs` also takes `--base-token=` / `--table-id=` so a
different Lark base can be checked against what's stored.

---

## Verification on demand

```
node apps/web/scripts/sync-verify.mjs          # the 15 checks, standalone
node apps/web/scripts/check-domain-parity.mjs  # JS helper vs the SQL function
```

`check-domain-parity.mjs` matters more than it looks: `canonical_domain()`
exists in Postgres (migration 0012) and is mirrored in
`canonical-domain.mjs` for the scripts. If those two ever disagree by one
character, the sync stops finding existing websites and silently creates
duplicate clients. Run it after touching either side.

---

## Repair tools (deliberate, not routine)

| Script | What it does | State |
|---|---|---|
| `merge-duplicate-clients.mjs` | Merges client records proven to be one company. Every decision goes through `merge-rules.mjs`. Dry-run by default; `--apply` to write. | 161 merged; **0 automatic merges remain** — everything left needs a human |
| `split-bundled-clients.mjs` | Splits client records that bundle several companies under one contact's name. | Dry-run only — **needs Rupash's go-ahead** |
| `cleanup-orphaned-lark-clients.mjs` | Deletes client rows nothing points at, but only when everything attached is a verified duplicate of data held elsewhere. | ~127 held back for review |

---

## The rulebook

`apps/web/scripts/merge-rules.mjs` is the single source for both sets of
rules. Import `evaluateMerge`; never re-derive them inline.

**Merge checkpoints** — a merge must clear every one:

| | Rule |
|---|---|
| CP0 | History is never collapsed |
| CP1 | A name alone is never sufficient |
| CP2 | Different company names mean different clients |
| CP3 | A shared domain is the only primary evidence |
| CP4 | No transitive chaining |
| CP5 | Never fuse two records that both hold data on different domains |
| CP6 | Organisation vs organisation needs a second signal |

**Sync rules:**

| | Rule |
|---|---|
| S1 | Never route a calendar date through a `Date` object |
| S2 | Capture unmapped source fields by exclusion, don't drop them |
| S3 | Reconcile against the source, not against your own mapping |
| S4 | Check column precision before calling a difference a bug |
| S5 | A one-to-many relationship never gets "first one wins" |
| S6 | A one-off data fix that the sync will undo is not a fix |
| S7 | An upsert-only sync cannot see a deletion, and silence looks like agreement |

---

## Non-negotiables

**Renewal history is never collapsed.** The portal holds one row per
contract period, so a client renewing five years has five rows with
different statuses. Records are keyed on the portal's own row id, so
expired and active rows for the same company always stay separate. Two of
the 15 checks enforce this. Merging CLIENTS re-points records; it must never
combine or delete them.

**Nothing is ever written back to a source system.** Laravel is `SELECT`
only (and read-only at the database grant, so even a bug couldn't write);
Lark is `record-list` and `record-get` only; Freshdesk is read plus
receiving webhooks.

**A deletion at source is recorded, never applied.** From 2026-08-18 the
Lark sync reconciles both directions: a record gone from the Base gets
`service_lines.source_deleted_at` set, which takes it out of
`v_service_expiry` and out of client_360's renewal buckets, and a record
that reappears has that cleared on the next run. The row itself is never
deleted — CP0 covers the source's history as much as our own, and a line
Verz invoiced against stays on the client's record. Absence is confirmed
with a direct `+record-get` per candidate before anything is marked;
missing from a paginated fetch and deleted at source are different claims,
and only the second may be acted on. Migration 0067 and rule S7.

**A client is a company, not a contact person.** A contact is identified by
email, never by name — one first name routinely covers a dozen different
people at a dozen companies.

---

## Real-time paths

- **Freshdesk** — live. Two Automation Rules push ticket create/update to
  `/api/integrations/freshdesk/webhook`.
- **Lark Base** — endpoint built, deployed and tested
  (`/api/integrations/lark/base-webhook`), but the Lark-side automation is
  not wired up; see `LARK_BASE_AUTOMATION_SETUP.md`. Not a blocker.
- **Laravel** — pull only, by design. No code is deployed to the portal.

Real-time keeps individual records fresh. It does **not** replace the full
sync, which is what resolves families, repairs anything that arrived without
enough context, reconciles deletions at source, and runs the checks.

Specifically on deletions: Lark Base automations fire on create and change,
**not on delete**, so the webhook can revive a line (any event for a record
proves it exists) but can never retire one. Only the full sync closes that
half. The failure mode of the gap is a deleted line staying live for a few
hours, not a live line disappearing — which is the right way round.
