# The public backups branch — what to do, in what order

**Roadmap R47 and R48. Prepared 2026-09-01; steps 2 and 3 are Rupash's to run.**

## What is true right now

Verified from outside the account, unauthenticated, not read from a document:

```
curl -o /dev/null -w "%{http_code}\n" \
  https://api.github.com/repos/rupashverz/verz-company-brain-v2--MIRA2.0
200
```

Both `verz-company-brain` and `verz-company-brain-v2` are public. Both carry an
orphan `backups` branch holding the full nightly export as plain, uncompressed
`.ndjson` — 82 tables, 70,182 rows. Client names, contact emails and phone
numbers, contract values, every question anyone has asked MIRA, and the
`connections` rows that carry the Lark Base token.

Live since 2026-08-16 on v1 and 2026-08-20 on v2.

`daily-backup.yml`'s own header records that this was shown to Rupash on
2026-08-28 and that he decided to change visibility himself later. This
document is what "later" needs.

## THE ORDER MATTERS, AND THE OBVIOUS ORDER IS WRONG

The instinct is to purge the branch first, because that is where the data is.
**Do not.** On Supabase's free tier there are no automated backups and no
point-in-time recovery — confirmed, all three projects are free-tier and
roadmap 3.5.2 / 10.2.2 are both still open — so that branch is currently the
only copy of this database that exists anywhere.

And it is a weaker copy than it looks:

- It is a **PostgREST row export**, not a `pg_dump`. Rows only.
- **There is no restore script.** `docs/VERSIONS.md` says so outright.
- Its documented restore procedure carries **five known defects** (R25), each
  of which fails partway through a restore.
- **`auth.users` is not in it.** PostgREST exposes only the `public` schema, so
  logins are outside the backup entirely.

So the sequence below closes the exposure *without ever leaving the system with
no backup at all*.

---

## Step 1 — Make both repositories private (Rupash, ~2 minutes)

GitHub → each repo → Settings → General → Danger Zone → Change visibility →
Private.

**This closes the ongoing exposure on its own** and touches nothing else. The
backup keeps running, the branch stays where it is, and every downstream
argument in `daily-backup.yml`'s header becomes true again — its original
justification was *"the repository is private, so the exposure is exactly the
repository's own"*, which was false when written.

Do this first, before anything below. Everything else can wait a week; this
cannot.

## Step 2 — Rotate what the branch exposed (Rupash)

Making the repo private stops new access. It does not unpublish what has
already been downloadable for two weeks, so anything that branch carried as a
credential must be treated as compromised:

- **The Lark Base token**, in `connections.ndjson` → the `lark` row's `config`.
  This is R48 and it is the one that matters most: it grants read access to the
  live renewals Base.
- Any other value in `connections.config` or `settings` that is a secret rather
  than a name. The design stores env-var NAMES rather than values, so this list
  should be short — check it rather than assuming it is empty.

After rotating, update the value in Vercel and in the GitHub Actions secrets,
then run `npm run lark:doctor` to confirm the sync still authenticates.

## Step 3 — Purge the branch history (optional, and only after step 1)

Private repositories still carry their history, and forks or clones taken while
public keep theirs regardless. Purging is therefore about tidiness and about
anyone with future repo access, not about the already-public window — which
step 2 is what actually addresses.

If you want it done:

```bash
git push origin --delete backups
```

Then let the nightly job recreate it. The job creates the orphan branch when it
is missing, so nothing needs editing — but **the vercel.json gate added on
2026-09-01 goes with it**, and the next backup push would start failing Vercel
again. Re-add it immediately after the branch is recreated, or delete and
recreate in the same session.

**Do not rewrite history with `filter-repo` here.** The branch is orphan and
holds nothing but backups; deleting and recreating is simpler, and history
rewriting on a branch with no shared ancestry buys nothing.

---

## Step 4 — Make the backup an actual restore point (mine, Wave 2/3)

Independent of the exposure, and the thing that turns this from a file into a
contingency plan:

- **Add a real `pg_dump` beside the ndjson.** It fails on Rupash's laptop (no
  Docker, no `pg_dump` — checked) but the backup already runs on
  `ubuntu-latest`, where both exist. One file that restores with one command,
  and it captures schema, functions, triggers, policies, sequences and `auth`.
- **Then test a restore into a scratch project.** An untested backup is a
  hypothesis. This is the single highest-value item on the roadmap right now
  and it is roughly a day.
- **Consider a second destination.** Every copy of this data currently lives at
  GitHub, the same vendor as the code. Supabase Pro (~$25/mo) adds managed
  daily backups with 7-day retention and removes the free-tier pause risk;
  object storage costs pennies and is genuinely off-site.
