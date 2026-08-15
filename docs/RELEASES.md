# Releases

A record of what was actually working at each tagged point, so "go back to
the version that worked" is a real instruction rather than an archaeology
exercise.

---

## v1.0.0 — 2026-08-15

**The first working Company Brain: three systems unified, verified against
their sources, and answering real questions in Lark through MIRA.**

Tagged at commit `a3d5c6a`, database at migration `0028`. `supabase migration
list` confirms local and remote agree on all 28.

### What works

**The data.** Laravel (maintenance portal), the Lark renewals Base, and
Freshdesk are all in one database, cross-linked by domain, and reconciled
field-by-field against their sources rather than against our own mapping.

| | |
|---|---|
| Clients | 2,949 |
| Websites | 3,593 |
| Contacts | 4,058 |
| Maintenance contracts | 4,538 |
| Domain / hosting / SSL / CDN lines | 6,214 |
| Support tickets | 30,005 |
| Logged conversations | 132 |

15 integrity checks run at the end of every sync and fail the run on a
regression. Both reconcilers report zero mismatches. Renewal history is
preserved one-for-one — 4,537 Laravel rows to 4,537 records, with 948
client+domain combinations holding more than one contract period.

**MIRA**, the Lark assistant. Answers in chat, acknowledges receipt with a
reaction inside a second, replies in-thread, and takes 8–30 seconds for a
real question. Direct messages are restricted to Rupash; groups are open to
their members. Duplicate deliveries are refused by a primary-key claim, and
refused deliveries are recorded so silence is diagnosable.

**The reasoner** answers the nine v1 questions 9/9 and the sixteen search
combinations 16/16, both against the deployed API rather than a local
reimplementation.

**Scheduled sync**: Freshdesk nightly at 02:00 SGT on GitHub Actions.

### What is NOT in this version

Stated plainly, because a release note that only lists wins is not useful.

- **No n8n.** Three workflows are written, rewritten against the real schema
  and tested against live data — the morning expiry digest, the Freshdesk
  ticket briefing, and the sync freshness watchdog. None of them runs,
  because no server exists.
- **No Dify.** The knowledge retrieval endpoint is live and serves Dify's
  External Knowledge contract from Supabase, so SOPs would never be copied
  into Dify. Dify itself is not installed. The direct reasoner answers
  everything today and passes 9/9, so nothing is waiting on it.
- **No roles or permissions.** This is the significant one. Any member of the
  Verz Lark tenant who can reach MIRA in a group can ask it anything about
  any client — contracts, prices, contacts, ticket history. There is no
  per-person check and no notion of one person seeing less than another. The
  web UI is gated to `@verzdesign.com` sign-in; Lark groups are not gated at
  all. **Do not describe this version as access-controlled.**
- **Laravel and Lark syncs are manual.** Both are ready to schedule and their
  cron entries are written, but both need a machine with a stable IP —
  Laravel's MySQL whitelists source addresses. That server does not exist.
- **The knowledge base holds one document**, a placeholder SOP. Search,
  ranking and the Dify endpoint are finished; the content is not there yet.
- **Attribution is anonymous.** `employees` holds a single fixture row, so
  every question is logged without an asker.

### Known data items awaiting a decision

- 292 client records bundling 885 companies under one contact's name; the
  split is built and dry-run only
- 4 sister-company families (Kumon, Solis, NUS departments, HCLI)
- 2 ambiguous merges (Dr. Mortgage / OneStop, Emporio Team / MultiNine)
- ~163 records flagged for human review, each with its reason recorded

### The data snapshot

**51,797 rows across 22 tables**, taken 2026-08-15 with `npm run backup`
and stored under `backups/2026-08-15T08-44-24-934Z/` — NDJSON per table plus
a manifest recording the git tag, commit and schema version it was taken at.

This matters more than it might appear: **Supabase's free tier has no
automated backups.** Before this snapshot there was nothing to restore from
at all. Tagging v1.0.0 protected the code and none of the data.

The backup directory is git-ignored and must stay that way — it holds real
client names, emails, phone numbers and contract values, the same rule as
the Laravel mysqldump.

Run it again any time with:

```bash
npm run backup
```

It exits non-zero if any table came back short of its own row count. A backup
that quietly holds fewer rows than the table is worse than no backup, because
it will be trusted.

### Going back to this version

```bash
git checkout v1.0.0
```

The database needs no rollback to reach this state — migrations 0001–0028 are
exactly v1.0.0's schema. Anything after this tag adds migrations 0029 and
upward, so reverting the code is enough unless a later migration is
destructive, and none is planned to be.

Environment variables live in Vercel and `apps/web/.env.local`, neither of
which is in git. A restore needs those too.
