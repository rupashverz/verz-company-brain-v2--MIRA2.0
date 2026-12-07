# Verz Company Brain — context for Claude Code

**New here, or on a new machine? Read [`HANDOVER.md`](HANDOVER.md) first.** It
has the state as of 7 December 2026, the setup steps and the open items.

This file is auto-loaded by Claude Code. Read it before making changes —
it captures decisions already made so you don't re-litigate them.

## YOU ARE IN v2.0. EVERY ID BELOW THIS BLOCK IS v1's. (2026-08-20)

This checkout is **verz-company-brain-v2**, a fork taken from v1 commit
`4981e9f` on 2026-08-20 so that major changes could be made without touching
the live Company Brain. **Both are live.** The rest of this file was written
for v1 and still names v1's project ref, deployment URL, repository and Lark
app in a dozen places — accurate history, wrong target. Nothing below has been
rewritten, because the reasoning in it is what makes it worth keeping.

**When this file names infrastructure, substitute:**

| | v1 (what the text below says) | v2 (what you are working on) |
|---|---|---|
| Supabase | `ykrlztftkfzpgulyulgk` | **`jevlmkmfchxuwpuehmgy`** |
| Vercel | verz-company-brain.vercel.app | **verz-company-brain-v2.vercel.app** |
| GitHub | rupashverz/verz-company-brain | **rupashverz/verz-company-brain-v2--MIRA2.0** |
| Lark app | MIRA, `cli_aaf5e328dc389ee6` | **MIRA 2.0, `cli_aa0cc727d379ded2`** |

- **NOTHING IN THIS TREE MAY WRITE TO v1. Fixes travel v1 → v2 only.**
  Rupash, 2026-08-20: *"this session is for v2 only so should never go and push
  anything to v1."* What actually enforces that, and what does not:

  | Enforced | How |
  |---|---|
  | `git push upstream` | its push URL is set to an invalid string, so it fails on DNS |
  | a push to v1 by ANY route | `.git/hooks/pre-push` matches the URL, not the remote name, so re-pointing a remote does not get around it. Tested both ways: v1 URL refused, v2 URL allowed |
  | writing v1's FILES | `confine-to-cwd.ps1` blocks Read/Edit/Write outside the shell's live cwd, so while cwd is inside v2, v1 is untouchable |
  | `gh` acting on v1 | `git config remote.origin.gh-resolved base`, installed by `scripts/hooks/install.sh`. **Added 2026-08-28 because it was NOT true before** |

  **`gh` POINTED AT v1 FROM INSIDE THIS TREE, AND NOTHING SAID SO
  (found 2026-08-28).** This clone has two remotes, `origin` (v2) and
  `upstream` (v1). With no default set, `gh` picks **v1**: `gh repo view`
  here answered `rupashverz/verz-company-brain`, and `gh run list` returned
  v1's workflow runs against v1's HEAD `92f1e1e`, a commit that does not
  exist in this repository. The pre-push hook does not cover it, because it
  matches URLs on `git push` and **`gh` is not a push** — `gh workflow run`,
  `gh secret set` and `gh api -X POST` would all have acted on production.
  **This also means a `gh`-based verification can certify the wrong system**,
  the same shape as `BRAIN_URL` defaulting to v1 in the eval suites. The
  2026-08-27/28 entry below records CI and deploy being checked green
  "directly via `gh api`"; if that ran from this checkout it read v1's CI.
  Re-checked after the fix: v2's own CI is green on `c66092f`.
  Fixed, and put in the installer because `.git/config` is untracked for the
  same reason `.git/hooks` is. **Check `gh repo view --json nameWithOwner`
  before trusting any `gh` output.**


  **Not enforced, and worth knowing rather than assuming:**
  - `cd` to the parent directory WIDENS the confinement hook and makes v1
    writable again. Stay inside v2.
  - **AND THE `cd` ONLY LASTS ONE TURN (measured 2026-08-28).** A standalone
    `cd` holds for the rest of that turn — verified with `pwd`, and by a v1
    `Read` being refused — and the live cwd is back at the WORKSPACE ROOT by
    the first tool call of the next turn, with nothing on screen to say so. A
    session that narrowed the boundary once and believes it is still narrow is
    wrong on every turn after. **Re-assert the `cd` at the top of each turn,
    before the first Read/Edit/Write.** A compound `cd X && …` is narrower
    still: it prints *"Shell cwd was reset"* and drops back after that one
    command.
  - The pre-push hook lives in THIS clone's `.git/hooks`. It does not protect
    v1's own checkout, so never run `git -C ../verz-company-brain …`.
  - A node script can read or write anything the process can reach; the
    confinement hook governs tool calls, not child processes. So **every script
    that writes to a database must assert its target first**, the way the ones
    in `.tmp-clone/` do:

    ```js
    if (ref !== "jevlmkmfchxuwpuehmgy") { console.error("REFUSING: not v2"); process.exit(2); }
    ```

    Read-only comparison against v1 is fine and often necessary. Writing is not.
  - Vercel: this tree's `.vercel` points at v2, but `--cwd ../verz-company-brain`
    would target v1's project. Never pass it.
  - **THE DEV SERVER DEFAULTED TO v1 AND IT COST A VERIFICATION PASS
    (2026-08-21).** The workspace `.claude/launch.json` had ONE configuration,
    named "brain", running `--prefix verz-company-brain/apps/web` — v1. A
    plain `preview_start` therefore served v1's pages on :3000, and a check of
    freshly-edited v2 login markup came back showing the OLD page, which reads
    exactly like an edit that did not apply. Nothing was written, so no damage;
    the cost is that you disbelieve your own correct work. It is now
    **`brain-v2` on :3001, listed FIRST**, and v1's entry is renamed
    `brain-v1-DO-NOT-USE`. Check the port before trusting what you see.
- **ALL FIVE CRON SCHEDULES ARE LIVE.** *(Corrected 2026-08-21 — this line
  said they were "commented out, `workflow_dispatch` only", and every one of
  them is active.)* Backup, digest, live-site checks, Freshdesk+Lark sync and
  the employee directory all run on schedule against **v2's** secrets, and have
  since 2026-08-20. A stale claim here is worse than no claim: it would have a
  future session believe nothing runs unattended and reason from that.
  `grep -c '^\s*- cron:' .github/workflows/*.yml` is the check.
- **v2 HAS ITS OWN LARK APP NOW — "MIRA 2.0", `cli_aa0cc727d379ded2`.**
  *(Corrected 2026-08-23. This bullet said "MIRA still belongs to v1 … until a
  second Lark app exists, treat every Lark write path here as pointed at
  production." All of that is false, and it is the dangerous kind of false: it
  makes a future session either avoid testing Lark from v2 for a reason that no
  longer applies, or believe a `lark:doctor` run said something about v1.)*

  Verified three ways rather than from config alone: `/open-apis/bot/v3/info`
  under this checkout's credentials answers `app_name: "MIRA 2.0"`,
  `cli_aa0cc727d379ded2`; `npm run lark:doctor` passes end to end against it;
  and `npm run eval:mention-gate` — which posts to the **deployed** webhook —
  only passes when the mention carries that app's `open_id`, so Vercel is
  authenticating as MIRA 2.0 too.

  **What actually needs care is no longer "which app", it is "which chat".**
  MIRA 2.0 is a real app in the real Verz tenant, so a message it sends reaches
  real colleagues. The DM allowlist and `assistant_chats` are what stand
  between a test and somebody's afternoon, not the app boundary.

  **How this was found, because the shape recurs.**
  `eval:mention-gate` hardcoded v1 MIRA's `open_id` while the gate reads
  `/open-apis/bot/v3/info` live. When the app changed the two diverged, and the
  one case CLAUDE.md singles out as proving the gate WORKS — rather than merely
  refusing everything — started failing. That reads exactly like MIRA having
  gone silent in every group. She had not: the fixture was mentioning a bot that
  is not this tenant's bot. **A test that fails for the wrong reason is worse
  than one that fails for the right one.** The eval now resolves the id from the
  same endpoint the gate does.

  **And one alarm that did NOT survive checking, recorded so nobody re-raises
  it.** `lark:doctor` reports "7 users, 5 departments visible" where the
  directory holds 126, which looks like a scope that would make
  `sync-lark-users.mjs` deactivate 119 people — its floor,
  `MIN_USERS_TO_TRUST_DEACTIVATION`, is 5 and would not have fired. It is not a
  shortfall: the doctor counts INDIVIDUALLY granted `user_ids` plus
  `department_ids`, and the sync expands those 5 departments into the same 126
  people. Confirmed by dry-running the sync — "the app is authorised to see 126
  user(s), fetched 126, 0 no longer in Lark". Two numbers measuring different
  things, which is why the check was to run it rather than to reason about it.
- **Scripts under `evals/` and `scripts/` default to v1's URL.** `BRAIN_URL`,
  `BRAIN_BASE_URL` and `BRAIN_API_BASE_URL` are set in `.env.local` to keep
  them on v2; unset them and the suites measure production while passing.
- **Verified working in v2** by running them, not by comparing config: all
  four syncs (Laravel, Lark Base, Freshdesk, staff directory), live-site
  checks, the backup workflow, the reasoner, auth, and `eval:search` 23/23.

## FINISH BY UPDATING THE TWO DOCUMENTS OF RECORD (2026-08-21)

Rupash's standing instruction: *"whenever you finish the tasks or I ask you to
update anything then always update these two - Roadmap and Company Brain
Blueprint (if need to update) so that this is the main copy that we can trust
and fully updated."*

| Document | Source | Served at | Kept honest by |
|---|---|---|---|
| **Roadmap** | `docs/ROADMAP.md` | `/admin/roadmap` | **CI gate** — `npm run roadmap:check` |
| **Blueprint** | `apps/web/content/architecture.html` | `/admin/architecture` | report — `npm run architecture:check` |

**`npm run docs:check` runs both.** Do it before saying a task is done.

Three things about this arrangement that are easy to get wrong:

- **The roadmap page is GENERATED and the blueprint is HAND-AUTHORED**, and
  they are guarded differently on purpose. `roadmap:check` is a hard gate in
  CI because its output is deterministic — any difference means the markdown
  was edited and the page not regenerated, so `/admin/roadmap` serves older
  text with nothing on screen to say which is older. `architecture:check` is
  only a REPORT, because the blueprint is deliberately a summary of
  `docs/ARCHITECTURE_DECISION.md` and will always be shorter; a hard version
  would either fail forever or be loosened until it never fired.
- **`content/architecture.html` is ALSO what the published artifact deploys
  from.** One file, two destinations, so the console page and the claude.ai
  page are the same bytes. It is a FRAGMENT — it opens at `<title>` with no
  `<html>`/`<body>`, because an artifact supplies that at publish time and the
  route supplies it here. Do not add a doctype to it.
- **`docs/ARCHITECTURE_DECISION.md` wins on any fact.** A designed page reads
  as authoritative whether or not it still is. If the blueprint and the ADR
  disagree, the blueprint is the one that is wrong.

**A TOOL NAMED ON THE BLUEPRINT IS READ AS A TOOL IN USE (2026-08-21).** The
page carried TWO tables over the same layers: one headed **Using** and filled
with the tool CHOSEN for each layer — LiteLLM, LLM Guard, the AI SDK, MCP,
Docling, Dify — beside one correctly showing those same layers holding
`direct to provider`, `—`, `hand-written loop`, `in-process`. **Seven rows
contradicted on one page.** Rupash found it by reading them side by side.

Two more copies nobody had compared said the same thing: the stack diagram in
§04 drew nine things that do not exist as though they ran, and the **SVG at the
top of the page** — the first thing anyone looks at — named LangBot, Langfuse
and the AI SDK as current. The checker found that one; I had not looked at it.

- **The fix was one table, not seven corrected cells.** Two places that can
  disagree eventually do — the same reason there is one `readFixtureDates()`
  for two callers and one filter inside `v_service_expiry`. The merged column
  is `Today → next`, so the distinction that got lost is what the column is FOR.
- **The ADR was fixed first**, because this file says it wins on any fact and
  **12 of its 22 §7 rows** named a tool that is not running. Fixing only the
  page leaves the authority wrong and the copy right.
- **Mark, do not redraw.** Showing where each piece will sit is what those
  pictures are for; what was missing was any way to tell the built half from
  the intended half. `.soon` = dashed, carrying the roadmap item that builds it.
- **A section declares its scope once.** Naming Dify in a risk table is not a
  claim that Dify runs, so §06/§07/§09 carry `data-scope="target"` and say so
  visibly — an explicit decision per section beats a judgement per word.

**`npm run architecture:claims` now gates this in CI**, and it is the one half
of `architecture:check` that does. The exclusion comment in `ci.yml` is still
right about the other half: coverage compares a summary against a document it is
ALLOWED to be shorter than, so a gate there would be loosened until it never
fired. Whether a tool name carries the item that builds it is not a judgement.

It guards **both directions**: a tool named as running that is not, and a tool
adopted while the page still marks it pending. The second drifts more quietly —
nobody reports a page for being too modest. The second assertion needed no new
source of truth: ROADMAP.md already strikes a done id and `roadmap:check`
already keeps that honest.

**Two traps, both hit while building it.** The struck-id regex was unanchored
at first, so it read `~~16.A.3~~` QUOTED INSIDE THE ROADMAP ENTRY DESCRIBING
THIS CHECK as a completed task and failed on its own prose; it is now anchored
to a list-item start, the same shape as `TASK_ID`. And `FACTS` in that script
had a hole of the familiar kind — it flagged ONLY-IN-ADR and ONLY-ON-PAGE, so a
figure in **neither** fell through both branches and printed `agree`. The
retracted `4 of 3,583` was exactly that, reporting agreement about a number
that no longer existed anywhere. **Absence on both sides is not agreement**, the
same shape as the merge detector reading "0 candidates" as success after its own
signal had been tidied away.

**Effort figures live in the ROADMAP, never in the ADR** — they change as items
land and the ADR should not. `architecture:check` caught that exact drift on
its first run: the 61–74 day estimate was on the page and nowhere in the ADR.

**A rule written down is not a rule enforced** — this file has the scars, rule
S5 having been broken twice inside the section documenting it. That is why the
roadmap half is a CI gate and not a note, and it was proven by breaking it:
editing `docs/ROADMAP.md` without regenerating exits 1 and names the fix.

## TWO SESSIONS, ONE WORKING TREE — read this before your first edit (2026-08-17)

Rupash runs more than one Claude Code session against this repo, and on
2026-08-17 two were live at once, both committing to `main` **in the same
working directory** minutes apart. Git does not protect you here. A branch does
not isolate anything when the other session shares the filesystem: you would
both be editing the same bytes, and `git checkout`/`git stash`/`commit -a` from
one session sweeps up the other's half-finished work with no conflict marker,
because nothing is merging. Read-modify-write on a file the other session
rewrote between your read and your edit is the same hazard, quieter.

**So the rule is: a second session works in its own `git worktree`, never in
the shared checkout.**

```
git worktree add ../verz-company-brain-<topic> -b <topic>
```

Separate directory, separate branch, one shared history, zero file collisions,
and the merge back is explicit. Vercel gives the branch its own preview URL, so
a large UI change can be seen before it touches production. Two one-time costs:
`node_modules` and `.env.local` are git-ignored, so the new worktree needs
`npm install` and a copy of the env file.

**MIGRATION NUMBERS ARE A SHARED NAMESPACE AND A WORKTREE DOES NOT ISOLATE
THEM.**

**AND A RESERVED NUMBER STOPS BEING USABLE ONCE A HIGHER ONE IS APPLIED
(2026-08-24).** The rule above is about COLLISION. This is about ORDER, and it
cost a renumber and two `--include-all` escapes in one day. Running parallel
lanes, each was given a reserved migration number up front — 0111, 0112, 0113
— and the coordinator applied its own 0114 while those were still being
written. `supabase db push` then refused every one of them:

```
Found local migration files to be inserted before the last migration on remote
```

A reservation holds the NAME. What the CLI enforces is the SEQUENCE. So:

- **Apply migrations only at a wave boundary**, once every lane has finished.
  Applying mid-wave forces every unwritten reservation above it to renumber.
- `--include-all` is the escape hatch and it applies EVERY pending file,
  including half-written ones from lanes still running. It was used twice here,
  and once applied a migration nobody had reviewed.
- Renumbering forward is cheap and is the right fix — the same conclusion the
  0059 collision reached. This rule exists because it happened within the hour of the rule above
being written: `0059_model_benchmarks.sql` was already on `main` and already
applied when the other session wrote `0059_audit_logs_append_only.sql`, so
`supabase migration list` came back with two local `0059`s, one applied and one
pending. The CLI keys on the numeric prefix, so the second would have been
treated as already applied and **silently never run**, which is the worst
available outcome for a migration whose whole job is to revoke a privilege.
Before naming one, `ls supabase/migrations | tail -1` against the SHARED
checkout, not your own branch, and check again immediately before pushing.
Renumbering is cheap; a migration everyone believes ran is not.

**Claim your scope in `docs/ROADMAP.md` before you start, in a section of your
own, and commit that immediately.** An uncommitted roadmap edit is precisely
what the other session overwrites. Append a new numbered section rather than
threading changes through someone else's; two sessions editing the same
paragraph is the one conflict this arrangement still allows.

**CLAIMED 2026-09-01 — two sessions are live in THIS checkout right now, and
neither is in a worktree.** Discovered the way this section predicts: files on
disk that this session did not write (`package-brochures.ts`, three `_tmp-*`
scripts, a modified `teaching/route.ts`), then four commits appearing in the
log between two of my own.

| Session | Scope | Do not touch |
|---|---|---|
| A (16.F.53, 5.8, 5.9) | the learning loop's human gate, the brochure corpus, the answer footer | `app/admin/teaching/*`, `app/api/admin/teaching/*`, `lib/brain/teaching.ts`, `lib/brain/package-brochures.ts`, §5.x and §6.13 in the roadmap |
| B (16.F.52, and this claim) | the regression corpus, §2.9.3 auto-benchmark, §6.16 latency | `evals/corpus/*`, `scripts/corpus-*.mjs`, §2.9 and §6.16 in the roadmap |

**Both sessions must commit by explicit path, never `git add -A`.** That is
what stops one sweeping up the other's half-finished work, which is the exact
loss this section records from 2026-08-27. Verified before the first such
commit that no earlier commit today had already done it.

**Delete this table when the second session closes.** A stale claim is worse
than no claim — this file has already carried one for four days.

The admin-console-v2 worktree finished and was
merged; its branch and worktree were deleted 2026-08-19, so `main` is the only
line of work and no directory is off limits. **A stale claim is worse than no
claim** — this table sat here after the branch was gone, telling a future
session to avoid every admin file and to look for a worktree that no longer
existed. Add a row when you take a scope, and delete it when you merge.

**A LIVE DEMONSTRATION OF WHY, NOT JUST THE RULE (2026-08-27/28).** Two
sessions ran against this SAME shared checkout at once — not a worktree on
either side, the exact setup this section says not to use. Both ended up
building the identical item (16.E.19, session + persistent memory wiring)
independently, at the same time, on the same files. It was caught mid-flight:
a live eval run in this session hit a genuine compile error in
`website360.ts` — a duplicate `const coverage` — that this session had not
written. Investigating found real, substantive, UNCOMMITTED changes on disk
(a different item, 16.C.4, a real shared-hosting bug fix) mid-edit, sitting
under the same checkout. Rupash confirmed the other session was real and
closed it. Its own next act, before closing, was `git add -A && commit &&
push` — which by definition swept up everything sitting on disk at that
moment, **including this session's own uncommitted edits**, since one shared
working tree cannot tell whose half-finished work is whose. This session's own
follow-up `git stash` immediately after found "no local changes to save" —
everything had already left in someone else's commit.

**No data was lost, and that was luck, not the arrangement working.** The two
sessions' work happened to be complementary rather than conflicting: this
session's route.ts/reasoner.ts edits and the other session's website360.ts fix
touched different files, and both were independently re-verified afterward —
diffed against what this session had built, and CI + Vercel deploy checked
green on the resulting commit directly via `gh api`, not assumed from a
commit message. **Had the two sessions instead been mid-edit on the SAME
file**, the identical `add -A && commit` would have produced a commit neither
session had reviewed as a whole, with no conflict marker to say so — exactly
what a worktree exists to make structurally impossible. The mid-edit
`website360.ts` collision this session actually observed (a file transiently
broken because it was mid-save on someone else's disk) is what that failure
mode looks like from the outside, on a file that happened not to matter to
the final result.

**If you are about to open a second session (a different Claude account
included) against this same checkout: use a worktree.** Nothing here argues
the rule was wrong to skip this once and get away with it — it argues the
opposite, from the one time this file can point at a live instance of the
exact hazard rather than a hypothetical.

**THE MERGE BACK, DONE ONCE AND WORTH COPYING (2026-08-18).** The rule above
says the merge is explicit and never says how. A worktree session finished the
money-redaction fix while the shared checkout held two unpushed commits of its
own, and neither tree touched the other:

1. Commit on the branch, then `git fetch` and **rebase onto `origin/main`, never onto
   the local `main` ref** — which in the shared checkout was two ahead and four
   behind at the same time. `origin/main` is the only version both sessions agree
   on.
2. **The rebase is where the other session's work arrives, and that is the point
   of the arrangement, not a nuisance.** Migration 0067 had added a third
   money-bearing key to `client_360` and a hand-written branch for it in
   `redactMoney`; the conflict is what surfaced it. Resolve, then re-run the evals
   and `npm run verify` AGAINST THE REBASED CODE — a suite that passed before the
   rebase says nothing about after it.
3. **`git push origin HEAD:main`**, which updates the remote without checking
   anything out in the shared working tree — the whole hazard. The other session
   does its own `pull --rebase` when it is ready, and its commits keep their
   content under new SHAs.

**A worktree cannot be deleted by the session living in it.** `git worktree
remove --force` deregisters it and deletes every file inside, then fails with
`Permission denied` on the directory itself: the harness re-enters that path
before every command and Windows will not delete a directory in use. The result
is correct and looks like a failure. **Check `git worktree list`, not the
filesystem**, to see whether it went; close the session, then `rmdir` the empty
shell.

## THE ADMIN CONSOLE HAS A DESIGN SYSTEM NOW — use it (2026-08-17)

Tailwind plus shadcn-style primitives in `apps/web/components/ui`, on the **real
Verz palette** (orange `F27835`, teal `13A99B`, charcoal `3A3838`), Poppins for
headings and Inter for anything dense. Dark mode is defined, not retrofitted.

**Build screens out of `Panel`, `Stat`, `Badge`, `Button`, the `Table` set,
`PageHeader`/`SectionHeader` and `EmptyState`. Do not write an inline style.**
`grep -r '#[0-9a-fA-F]\{3,6\}' app/admin` should stay at zero hits: one stray
`#666` is invisible in light mode and wrong in dark.

Three things learned building it, all of which cost a round trip:

- **A converted component is not a converted page.** The console was rebuilt
  screen by screen and still looked like the old one, because the COMPOSITION
  was untouched: heading, bare grid, heading, bare table, all floating on the
  page background. Content belongs in `Panel`s. Measured: 2 of 7 blocks on a
  page had any container.
- **Density is a feature of a data table.** A People row was 111px. The fix that
  worked was not the cell that looked tall (identity, 40px) but the one that
  was (capabilities, 122px of seven wrapping chips). **Measure the cells, not
  the row.** Target 44–56px.
- **The explanation goes behind an info icon, not above the table.** The
  sentences in this console are worth keeping and are not worth three lines of
  grey prose before any content. `Panel`'s `description` prop is a tooltip.

`npm run eval:admin-auth` covers every page and route by reading the directory,
so a new screen is checked because it exists. Run `npm run build`, never
`tsc --noEmit`.

## What this project is

The Verz AI Transformation programme: a shared **Company Brain** data/AI
foundation, with the **Maintenance Brain** as the first system built on top
of it. Web Brain, Sales Brain and Digital Marketing Brain are explicitly
deferred — don't build toward them yet, but don't design anything that
would block them later either (see `docs/DATA_MODEL.md` §"What's
deliberately not modeled yet").

Full narrative plan: `docs/PROGRAMME_PLAN.md` (exported from the original
planning document — read this for the "why" behind phases, cost staging,
and the AI model routing strategy). This CLAUDE.md is the "where things
stand" complement to it.

## Read-only by design: nothing is ever written back to a source system

Verified in code, 2026-08-15, not assumed:
- **Laravel**: `sync-laravel.mjs` issues only `SELECT`. The DB user is
  SELECT-only at the cPanel grant level, so this is enforced outside our
  code too. The old `POST /api/integrations/laravel/sync` push endpoint was
  **deleted** (migration 0010's header explains why it was broken anyway).
- **Lark**: `sync-lark.mjs` only ever shells out to `lark-cli base
  +record-list`. No create/update/delete command appears anywhere.
- **Freshdesk**: the sync reads via the REST API; the webhook route
  *receives* pushes from Freshdesk and writes only to Supabase.
- The three `POST` calls that do exist go to our own infrastructure: an
  n8n handoff (not configured, so inert), our own `/api/brain/ask`, and
  Lark's `tenant_access_token` auth endpoint.

**Future intent, stated honestly rather than promised away.** The programme
plan does anticipate two *additive* writes later — a Lark chat reply when
someone @-mentions the bot (Phase 5), and an AI-drafted **private note** on
a Freshdesk ticket, human-approved, never client-visible (Phase 6). Neither
modifies a source-of-truth record: not a Lark Base row, not a Laravel
maintenance record, not a ticket's own fields. If Verz wants a hard rule of
"never write anything anywhere", Phases 5 and 6 need rescoping — that's a
business decision, not a technical constraint, and it hasn't been made yet.

## Paid vs free service credits — Verz's own terminology (2026-08-15)

**Man-hours ARE service credits.** Same quantity, two names; answer either
wording with the same figures.

**The same number means two different things depending on what bought it**,
and migration 0028 encodes the rule:

| Where the hours sit | Meaning |
|---|---|
| A **Service Credits (SC)** or **Custom Service Credits (CSC)** record (`laravel_type_id` 12, 18) | **PAID** — the client bought them |
| Inside a **maintenance package** (WP Maintenance Basic/Optimize/…, Shopify …, Website Maintenance Gold/Platinum) | **FREE** — included with the plan |

Confirmed against real data before encoding: paid types are 770 rows of which
**99%** carry hours (15,111h contracted); packages are 3,768 rows of which 65%
do (54,855h) — the other 35% being the types that never have hours at all, like
SEO, SEM, SMM and Annual Renewal Warranty.

`maintenance_types.is_paid_service_credit` is a **generated column** over
`lower(title) like '%service credit%'`, not a hand-set flag. That matters
because `maintenance_types` is upserted from Laravel on every sync, so a
manual boolean could silently disagree with the title beside it — and because
a new "Extra Service Credits" type added in Laravel gets classified with no
code change. Surfaced as `credit_type` ('paid' | 'free') on
`v_maintenance_expiry` and in `client360`, and the reasoner is instructed
never to quote a balance without saying which kind it is.

**The same paid/free split shows up in whether hours get LOGGED at all, not
just in whether a plan carries hours (16.0.8.12, 2026-08-24).** Of plans in
the tracking era, **paid credits are zero-used 39.2% of the time; free
package hours are zero-used 63.2%** — a client who paid for hours is nearly
twice as likely to actually have some logged against them as a client whose
hours came bundled with a plan. One type accounts for most of the gap:
`Website Maintenance (Free)` (`laravel_type_id` 7) holds 1,562 of the 2,243
zero-used plans system-wide. Not a data-quality question — `lib/brain/hours-
tracking.ts`'s own five-state breakdown (`tracked`/`ended_unlogged`/
`none_logged`/`unknown`/`too_early`) already rules out a sync defect — it is
a business fact about which kind of hours actually get drawn down.

## MIRA is the assistant's name, and `npm run lark:doctor` is how you check it

**MIRA** — *Maintenance Intelligence & Records Assistant, by Rupash Pratap*.
App `cli_aaf5e328dc389ee6`. The name alone goes everywhere a person sees it;
the expansion lives in the Lark app's Description field.

> **MIRA IS A DOOR, NOT AN AGENT (corrected 2026-08-21).** Rupash: *"Channel is
> the door that user/staff will be using and may call the agents (multiple
> agents) based on the tasks. Don't treat MIRA as an agent — it is just a door
> inside the channel."*
>
> Everything below, and most of this file, calls MIRA "the assistant". **That
> was true while there was one Lark app and one agent behind it, and it stops
> being true in Phase F**, where Maintenance alone holds seven specialised
> agents — records, tickets, renewals, hosting, domains, SSL, troubleshooting —
> all reachable through this same door. Keeping the old wording would make
> *"which agent answered?"* unanswerable, which is exactly what the per-agent
> attribution in 16.0.2's ledger exists to answer.
>
> **The channel is the door; the agents stand behind it.** Read `assistants`
> rows as agents and the Lark app as a channel, not as the same object. Full
> stack in `docs/ARCHITECTURE_DECISION.md` §4.0.
>
> **AND THE SEVEN SPECIALISTS ARE RETIRED, 2026-08-30 (16.F.27). The door/agent
> distinction above STANDS; what changed is that there is one agent behind the
> door again.** Rupash, shown that the eight agents held 73-85% identical tool
> sets and that the `domains` agent held `get_hosting` while the `hosting` agent
> did not: *"Drop the agent layer entirely — one MIRA, specialisation lives
> purely in tools ... which means the channel is MIRA (Door through lark) and
> MIRA will then look the specilists."*
>
> **The system had been specialising on TWO axes at once** — `hosting` was an
> agent AND `get_hosting` a tool — so neither taxonomy could say what it owned
> and the agents accumulated the same tools. Specialisation now lives in the 18
> TOOLS, where `tool_sources` enforces it (ALL-not-ANY, 0117); `assistants`
> holds one active row.
>
> **What settled it was the ledger, not taste — 2.15x, like-for-like**: the same
> SNM three-subject question ran 23 times as a fan-out at $0.1349 average and 5
> times as one agent at $0.0626, cheaper AND faster. *(An earlier figure of
> 10.9x compared the corpus-wide fan-out and single-agent averages, which are
> different question MIXES — a real number that was not a comparison.)*
> One agent holding all 18 tools answers such a question in one turn. Verified
> live afterwards: *"check SNM's domain, hosting and SSL"* now returns one
> answer covering all three.
>
> **Nothing was deleted and one row reverses it.** Migrations 0178/0179 bind
> `mira-lark` to `mira` and set the seven to `status = retired`. `route.ts`
> gates fan-out on `!channel.boundAgentKey` and `door-agent.ts` gates the
> routing cascade on the same field, so `UPDATE channels SET assistant_key =
> NULL` turns both back on with no deploy — **which is exactly how they were
> turned ON, quietly, on 2026-08-26.** `npm run eval:one-agent` asserts the
> collapsed state on every gate run so it cannot drift back unnoticed.
>
> **`ai_conversations.assistant_key` carries no FK deliberately (0092), so the
> 123 answers attributed to retired agents survive.** A DELETE would have
> cascaded through eleven tables and taken every grant and prompt version with
> it; `role_assistants` is left intact as the rollback record.

**Before diagnosing anything Lark-related, run `npm run lark:doctor`.** Five
layers fail independently and all five look identical from the chat — silence.
It checks credentials, the published version, the event subscription, the
scopes *on that version*, Base access, and whether any real message has
arrived, and each failure names its own fix.

Two things that cost hours and are baked into that script:

- **Configuration lives on the VERSION, not the app.** A version snapshots
  its scopes and events at release. Granting a scope and not re-releasing
  leaves the live app on the old snapshot. This is how `events: []` survived
  several rounds of "I approved it".
- **The event subscription and the scopes are separate.** MIRA had all 20
  scopes, a saved callback URL, and `events: []` — so Lark had nothing to
  push, and nothing reached the endpoint at all. Neither accepted nor
  rejected. Check `events` first.

**Access control: three gates, all failing closed, all verified live.**
(1) WHO — `lib/brain/access.ts`, the single resolver behind `/api/brain/ask`:
role capabilities ∪ per-person grants − denies, deny beats grant, a resolver
error denies (migration 0029). (2) WHERE, DMs — allowlist on `chat_type ===
"p2p"`, Rupash only. (3) WHERE, groups — `assistant_chats` (migration 0034),
default `blocked`; the join event refuses an unauthorised adder and leaves,
and the answering path re-checks every message because the bot can be added
while this endpoint is down. Managed at `/admin/assistants/[key]`.

**`BRAIN_ACCESS_MODE=whitelist` IS LIVE as of 2026-08-15.** 126 people synced
from Lark, all with emails. Verified five ways: super admin answered, staff
answered, suspended contractor refused as *suspended*, unknown person refused
as *not on the staff list*, machine caller unaffected.

**The bug that nearly made it meaningless, because it will recur in spirit:**
`resolveIdentity()` exempted any request carrying a valid service token, first
and unconditionally. The Lark webhook is trusted infrastructure so it uses that
token — and it also passes the asker's open_id. Every Lark question therefore
skipped the whitelist entirely, and flipping the flag would have changed
nothing while looking like it had. A service token attests *"this came from our
own infrastructure"*, NOT *"this is on nobody's behalf"*. When a trusted caller
names a person, it is asking on behalf of that person, and that person is who
the check is about. The exemption now requires no identity hint.

**`BRAIN_ACCESS_MODE` is trimmed before comparison** — PowerShell appends a
carriage return when piping, and `"whitelist\r" === "whitelist"` is false.

## MONEY IS A REAL CAPABILITY NOW — it was decorative for two days

`client.money` sat in the matrix since 0029, togglable on every role, described
as gating commercial data, and **gated nothing**: no tool mapped to it, and
`client_360` spreads whole database rows. Proven by asking as a Staff user and
getting contract values back.

Fixed in 0046 by FIELD-level redaction (`lib/brain/redact.ts`), not tool
filtering. Tool-level gating works when a capability maps onto a whole tool;
money is a few fields inside a result everyone should otherwise see, so removing
the tool would take contacts, websites and tickets away to hide three numbers.

**Service credits are deliberately NOT restricted.** Rupash: *"service credits
balances can be visible to staffs as those are not sensitive data."*
`hours_remaining` is operational — what the person answering the ticket needs.
`contract_value` is commercial. The original capability description bundled
them, which is why they needed separating rather than hiding together.

Roles now include **Project Manager** and **Digital Marketing**, both with
Money. All editable at `/admin/roles`.

**AND THEN IT LEAKED THROUGH FOUR KEYS IT DID NOT NAME (2026-08-18).**
`redactMoney` rewrote `maintenance_plans` and `service_lines` and stopped, which
reads as complete because those are the tables that hold a price. `client_360`
also returns `domains`, `hosting`, `ssl` and `cdn` — `byType()` filters holding
the **same row objects** — and `stripRow` returned a shallow COPY, so rewriting
`service_lines` left those four arrays pointing at the originals. Someone without
Money got line prices back through `hosting`, underneath a note saying commercial
values had been removed. Reproduced on live data before fixing.

- **A key list has to be kept in step with a response shape that grows; a walk
  does not.** `stripDeep` now removes any MONEY_FIELD at any depth under any key,
  so a future bucket is covered because it exists. 0067 proved the point while
  the fix was being written: `service_lines_removed_from_lark` arrived and needed
  a branch of its own under the old shape.
- **The first version of the walk was still wrong, and the eval caught it.** A
  `WeakSet` visited-guard returns the ORIGINAL on the second sighting of a shared
  row — which is exactly what `service_lines` and `hosting` are. It memoises
  original → cleaned copy in a `Map`. **A visited-set is for cycles; shared
  references need a memo.**
- **`npm run eval:money` asserts no money field survives ANYWHERE**, walking the
  returned object rather than checking the same keys the code checks — a test
  that enumerated the buckets would have passed against the bug. It runs the real
  `client_360` against the live database, and asserts the UNREDACTED record
  carries money in those buckets FIRST, because a client with no priced line
  passes vacuously (CP8 again).

**Where else this shape lives: anywhere one array is filtered into another and
something later rewrites only the first.** Redaction is the case that matters
because the failure is silent and looks like success.

## A GLOBAL TOGGLE IS NOT THE FIX FOR ONE DOCUMENT (2026-08-27)

The PII/credential scanner (16.B.2, `lib/brain/pii-scan.ts`, `BRAIN_PII_SCAN`
setting) found one real, deliberately-shared credential Rupash wanted the team
to keep seeing. The fix that shipped is `pii_scan_exceptions` (migration
0165) — a per-document, per-rule, per-VALUE-HASH exception (never the
plaintext), consulted only by `scripts/sync-lark-wiki.mjs`.

**The first attempt was `BRAIN_PII_SCAN` → `flag`, globally, and it was wrong
— caught by the gate suite, not reasoned out first.** That setting is read by
THREE write paths, not the one it was described as covering:
`sync-lark-wiki.mjs`, `lib/brain/teaching.ts` (every human correction into
`persistent_memory`) and `scripts/synthesis-write.mjs` (AI-synthesized ticket
content). Flipping it silently stopped redacting credentials in the other two
as well — proven live in minutes, `evals/teaching.mjs`'s own synthetic-AWS-key
fixture survived unredacted the moment the setting changed. Reverted
immediately.

**Before reaching for a setting that already exists, check every consumer of
it, not just the one you're thinking about.** `grep` for every reader before
changing a shared toggle's value — this is the second time this file records
that exact lesson (`client.money`, `model_providers.status`), and the fix both
times was the same shape: narrow the mechanism to what actually needs to
change, not the blast radius of the nearest existing switch. Full story,
including two more real bugs found building the narrow fix (an
`admin_writable_fields` gap, and the exempted document turning out to have
already been hand-edited independently while this was in flight):
`docs/ROADMAP.md` 16.B.2.7.

## MODEL ORCHESTRATION — routing, failover, caching (2026-08-15)

- **Routing.** A cheap-tier classifier picks simple/standard/hard. `simple` →
  cheap model, benchmarked at 9/9 on the v1 suite before being enabled.
  `standard` stays on the strong model deliberately — combining several records
  about one client is where a weaker model blends them.
- **Failover on BUSY.** A 429 cools that model for 30s and re-picks rather than
  retrying the same one. Escalation goes UP before down; a downgrade is logged
  at error level because it risks a worse answer.
- **Caching was already working.** Moonshot does automatic prefix caching — a
  direct probe showed 1,536 of 1,713 tokens served from cache on a repeat call.
  **RE-MEASURED 2026-08-24 (16.A.8): the whole prefix is 3,328 of 3,446, and
  that older pair is the SYSTEM MESSAGE ALONE.** `tools` serialises AHEAD of
  the system message, so the tool array — 1,855 tokens of it — is the first
  thing the cache sees and was never in the original figure. Which means
  `allowedToolNames()` forks the cache rather than the prompt: staff are
  offered 8 tools and admins 9, so the two populations warm separate cache
  lines. Cold across that boundary, 38.7%; once each line is warm, 92.8%.
  The bug was that the reasoner's accumulator only carried input and output
  tokens and `computeCost` charged everything at full rate, so **every cost
  figure before 0048 was ~34% overstated**.
- **Measured cost:** simple question ~$0.005, complex ~$0.037.

**PROVIDER_KEY NOW CHOOSES THE ADAPTER (16.0.4, 2026-08-21).** It used not to.
`BRAIN_LLM_PROVIDER` picked one adapter for the process and cached it forever,
while the registry loaded `models.provider_key` on every request and the call
site threw it away — `pickModel(tier)?.modelId`, at two sites, the second being
the failover re-pick. So an active Claude row in the tier the classifier picks
would have POSTed `claude-…` to api.moonshot.ai, and the error would have read
like a Moonshot outage.

- **`providerFor(key)` is the only place a vendor key becomes an
  implementation.** An unbuilt provider throws THERE, before a request is built.
  `resolveProviderForTier(tier)` resolves the model first, then its adapter.
- **`loadChains()` now reads `model_providers.status`.** It never did: a
  provider switched off in the console stayed fully selectable, which is
  `client.money`-gates-nothing in a different table.
- **Both Moonshot call sites pass `pickModel(tier, "moonshot")`.** The filter
  matters most on failover, which re-picks mid-request under load.
- **`BRAIN_LLM_PROVIDER` is now only the floor** — used when the registry offers
  nothing at all. Delete it once a release passes without it firing.
- `npm run eval:providers`. **The assertion that matters is
  `pickModel(tier, "anthropic")` returning nothing** — the old one-argument
  version returned three Moonshot models, which is the misroute itself.

**AND THE WHOLE MODEL LAYER WAS UNTESTABLE, WHICH IS WHY NONE OF THAT WAS
CAUGHT.** `lib/brain/llm/` could not be loaded by raw Node at all: `registry.ts`
imported `@/lib/supabase`, local imports carried no `.ts`, and `types.ts`
declared `LlmError` with constructor **parameter properties**, which are
non-erasable. Three violations of a rule this file already states — and unseen
because nothing there had a test, so nothing had ever tried to import it.

**`scripts/check-eval-imports.mjs` now guards it, and this time it exists.**
`tsconfig.json` had claimed that since 2026-08-21 and the file was never
written, so the incident the comment describes could recur silently. It walks
every eval's import graph for path aliases, missing extensions, and non-erasable
syntax; it is in `npm run gate`, so CI and the pre-push hook both run it.
**It fired on its own documentation first** — the parameter-property rule
matched the comment in `types.ts` quoting the syntax while explaining its
removal, the second self-match in one day. It strips comments and strings first.

**IF YOU CHANGE THE CLASSIFIER, remember Kimi is a REASONING model.** It thinks
before answering, in a separate channel. A tight `maxTokens` truncates it
mid-thought and returns EMPTY content — 8 and 64 both did, and the router
silently fell back to medium on every request. And when reading the reasoning
channel: **content beats reasoning, and the last mention wins**, because a
deliberating model says *"this isn't hard"* while concluding the opposite.

## THE HARNESS — tracing, the prompt gate, feedback (2026-08-16)

Built because §6.5 onward (classification, investigation, drafting, actions)
came into view and **you cannot safely give more autonomy to something you
cannot see, cannot test before shipping, and have no quality signal on.** All
three were true. Full reasoning in `docs/ROADMAP.md` §6.15.

- **`tool_calls` (0049) records the PATH, not just the destination.** Every tool
  invocation: which, what arguments, rows returned, duration, error.
  **Summaries, never payloads** — a `client_360` result is 10KB+ and six rounds
  of those across thousands of questions would dwarf every business table, for
  data nobody reads twice. Same rule as Freshdesk ticket bodies.
  **`result_rows` is the most diagnostic column**: a tool that errors and a tool
  that returns nothing look identical from the answer and are different
  problems. **No FK to `ai_conversations` deliberately** — that row is written
  after the answer completes, so a question that dies mid-loop would have its
  trace rejected, and that is the trace most worth keeping. `ReasonerError`
  carries the partial trace out. `npm run trace`.
- **A prompt version can be tested before it goes live (0050).**
  `/api/brain/ask` accepts `promptVersionId` from a service caller. **An ID,
  never prompt text** — accepting text would make the endpoint execute a
  caller-supplied system prompt with a shared token as the only gate. The
  verdict lands on the version row; the console shows it and offers one-click
  revert. **Not a hard gate on purpose**: one administrator, so a publish flow
  that blocks on a red suite locks Rupash out on the day he most needs in.
  Verified: **passed 9/9** against the live version.
- **Answer feedback (0051).** 👍/👎 in the web chat; in Lark a bare "wrong" or
  "thanks" within 30 min. The detector matches the **whole message** against a
  closed set — "wrong" is feedback, "the hosting record is wrong" is a question,
  and misreading the second swallows a real request in silence. 25 cases in
  `npm run eval:feedback`, mostly the false positives it must not produce.
  **Unrated is never folded into neutral**: reports state how many were rated at
  all, because treating silence as approval is how a feedback system lies.
- **Dead ends need nobody to press anything.** `/admin/platform/quality` lists
  every question where `search_clients` returned nothing. That is a failure
  whether or not anyone said so, and it is the signal that works from day one.

**THE HARNESS EARNED ITS KEEP WITHIN THE HOUR.** A trace showed MIRA trying five
searches for "Sree Narayana Mission" and giving up. The client was there the
whole time: `sreenarayanamission.org` in `websites`, three contacts at
`@snm.org.sg`, project filed as "Sree SNM", and the client record named
**"Nishani"** — Laravel's `client_name` being a contact person again. Not one of
the asker's words appeared in any searchable NAME field. Only the domain had
them. Two gaps, both now fixed in `search_clients` with eval cases:

- **A company name is often its domain with the spaces taken out.** A multi-word
  query, de-spaced, is now matched against `websites.domain`. **Multi-word is
  load-bearing, not tidiness** — measured on the real 3,583 websites, `%group%`
  and `%asia%` each match 60+, so a single common word would flood the result,
  and a search returning forty clients is its own kind of no answer. A single
  word is already covered four other ways (client name, contact name, project
  name, former name).
- **A bare domain is also an EMAIL domain.** `snm.org.sg` typed on its own only
  ever looked at websites and project urls, so the three contacts at that domain
  were invisible. Typing the organisation's email domain is one of the most
  natural things to type when you know who they are and not what their website
  is, and it was the one shape that found nothing at all.

**IF YOU ADD A TOOL, ADD A CASE TO `summariseToolResult`.** The fallback says
`(no summariser for X)` in the text it produces, deliberately — a generic count
that reads like a real summary is how a tool goes a year with traces that say
nothing. And write the case from the tool's ACTUAL return shape: the first
version of this file guessed `r.tickets` and `summary.client_name`, neither of
which exists, so every trace reported "client: … 0 tickets" for clients with
both. Caught by asking one real question and reading the row.

**The eval suite lives in `lib/brain/eval-suite.ts` and BOTH runners import it.**
Node 24 strips types on import, so `evals/v1-questions.mjs` loads the `.ts`
directly. Keep it free of path aliases and non-erasable syntax or raw Node stops
being able to load it. This is deliberately not a second copy of what counts as
a correct answer — one duplicated-with-a-comment pair (the Freshdesk resolution
logic) is enough for this repo.

## THE BUNDLE SPLIT AND THE TWO DEFECTS IT INTRODUCED (2026-08-16)

Rupash approved the split: *"many people can have a same name but this doesn't
mean they are one person."* **606 new client records, 902 companies unbundled**
— "Michelle" was holding fifteen companies, "David" fourteen. The four subdomain
families (HCLI, ten NUS departments, Kumon's country sites, Solis Benelux and
Switzerland) were split too, per *"you can mark them seperate for now"*.

**It introduced two defects, both now fixed, and both worth knowing about
because they are the same mistake in two places: the split moved SOME of a
company's things and left the rest behind.**

1. **Contacts were COPIED to every company in the bundle** — 2,968 of them.
   Toppan Forms ended up holding Ken's addresses at RECA, Wayward Tours, Dessert
   Guru, RECC, PAF Advisory and Perfect Pairing. The reasoning in the code was
   that the person is genuinely the contact for all of them — true, but their
   *address* is not.
   **Migration 0016 had already anticipated this** and put
   `contact_name`/`contact_email` on `maintenance_plans` for exactly this case;
   the split never read it. `scripts/fix-split-contacts.mjs` cleans up, and the
   split now assigns from its own plans.
   A contact whose email domain matches the client's OWN website is kept — a
   first version dropped those and left almost every client with exactly one
   contact.
2. **Service lines were left on the survivor** — 77 of them. The split only
   relocates a line whose WEBSITE also moved. `scripts/fix-service-line-owners.mjs`
   moves each line to the client that owns its website, which is an invariant
   rather than a judgement: `client_360` shows lines and websites side by side,
   so if they name different clients one of those screens is lying.

**Fixing both dissolved most of the merge problem — but "held back nothing" was
a BLINDED DETECTOR, not a clean result.** 36 groups were held; afterwards the
script found 8 unambiguous merges and held back nothing, and that reads as
success. It was not. **Every candidate pair came from one loop: a service line
on client A whose website belongs to client B.** That detects a shared domain
only INDIRECTLY, through a record straddling the boundary — and
`fix-service-line-owners.mjs` had just moved every straddling line onto its
website's owner. The straddle count went to zero, and every candidate with it,
while **fourteen domains sat in the database under two client records each**,
two of them both named "Almarc Engineering Pte Ltd".

Found by disbelieving a disagreement: roadmap item 4.7 said "18 domains with
more than one website row" and the script said "0 candidates". One had to be
wrong. **A detector that infers its signal from a second thing stops working
the moment that second thing is tidied up, and it fails SILENTLY — the run
looks clean, which is the most expensive way to be wrong.** The script now
asserts the property directly: two website rows, one canonical domain,
different clients.

**And with sight restored, 3 of 8 "confident" merges were wrong** — each
through a different hole, so each got its own checkpoint:

- **CP7 — a corporate GROUP shares email domains.** CP6 takes a shared contact
  mail domain as its second signal, which is sound for person-vs-company and
  false for "PSC Corporation" against "Hanwell" on `topseller.com.sg`: Hanwell
  Holdings is PSC's parent, so both the shared website domain and the shared
  mail domain are explained without the two being one client. Company-bearing
  means plans and service lines, **never tickets** — a ticket names whoever
  raised it, and counting it would block the person-into-company merges this
  script exists for ("Jayden" has two tickets and nothing else).
- **CP8 — an empty row cannot corroborate.** CP2 compares company names taken
  from RECORDS, so a client with no plans, lines or tickets contributes nothing
  and the check passes **vacuously**. "Tai Sin (Maintenance 2019)" (0/0/0) came
  one run from swallowing "The Maia Concept". Same failure as unrated feedback
  folded into neutral, and as an erroring tool looking like an empty one.
- **CP9 — sister companies share a brand, not an identity.** A shared brand word
  is exactly what makes CP6's `nameOverlap` fire, so the sister-company case
  sails through the check meant to catch it. "Terumo Indonesia" vs "Terumo 4
  websites" on `terumo.co.ph`. Rupash already ruled on this shape: *"NUS are
  also sepeartes but they are sister companies"*.

**When a judgement call keeps being hard, check whether the data is lying
first — and when it suddenly gets easy, check whether you deleted the
evidence.**

**A third case, and the data settled it too.** 2,421 service lines have no
website at all — Lark rows whose "Domain Linked" never matched, carrying a bare
company name in the description. That looked like a judgement call (match a
description to a client name) until it was measured: **941 of them already sit
on exactly the client their description names.** That is the rule validating
itself before being used, and against that baseline 179 named one client and sat
on another. Moved by `scripts/fix-orphan-service-lines.mjs`. Toppan Forms went
from nine service lines to three.

**What it refuses to guess at, which is most of the rest.** 92 lines name a
company that exists as TWO client records — picking one is a merge decision
wearing a different hat. 1,209 have no exact name match, and fuzzy matching
there is name-based identity resolution, which is what built the fictional "Ace"
client out of three unrelated businesses. Both groups are reported, not guessed.
Match is exact after normalising, five characters minimum so a description of
"SSL" cannot claim a client.

## CI BUILDS WITHOUT CREDENTIALS, AND A LOCAL BUILD DOES NOT (2026-08-18)

**Five commits merged to main with CI red and nobody noticed**, because the
Vercel deployment status was checked after every merge and the CI workflow was
not. Vercel builds WITH the environment variables set; CI builds without them,
deliberately, and `ci.yml` says why in a comment that turned out to be a
prediction:

> *"No .env is provided on purpose. The build must not require real
> credentials; anything that reads Supabase/Dify config has to do it at request
> time, not at module load. If this step ever fails for a missing env var, that
> is the bug."*

It was the bug. `/auth/mfa` called `supabaseBrowser()` in the component
**body**, and a client component's body still executes during prerendering — so
it ran at BUILD time and threw when there were no credentials. `useMemo` would
not have helped; it runs in that same render. Construct the client inside the
handler or effect that uses it.

**A STALE DOCUMENT OF RECORD CANNOT BE PUSHED FROM HERE ANY MORE (2026-08-21).**
`73702fe` edited `docs/ROADMAP.md` and pushed without regenerating
`content/roadmap.html`. CI went red. **Nobody looked for twelve minutes**, and
the next commit turned it green *by accident* by regenerating the page as part
of unrelated work. The section above already warned about exactly this, which is
the point: **the gate was never the weak part — reading CI after pushing is.**

- **`.git/hooks/pre-push` now runs `npm run gate:push`** after its v1-URL
  refusal. *(Was `gate` until 2026-08-28. `gate` grew from 7 entries to 48 and a
  dozen of the new ones are LIVE suites; they self-skip in CI, which has no
  `.env.local`, so the hook was quietly running strictly MORE than CI did —
  minutes and real model spend per push. `gate:push` runs `gate` under
  GATE_OFFLINE=1, reproducing CI's condition rather than curating a second
  list. 44s. See roadmap 16.C.5.)* A failure blocks the push instead of notifying afterwards. No network
  and no credentials; both checks read local files. `--no-verify` is the escape.
  *(Corrected 2026-08-25 — this bullet and the one below it said `docs:gate`,
  a script that does not exist. `scripts/hooks/pre-push`'s own text has always
  called `gate`; CI's `verify` job does too (`.github/workflows/ci.yml`). Found
  by 16.F.10's own lane while it was citing this section as evidence, the same
  "checker matches its own documentation" shape CLAUDE.md already names twice.)*
- **`gate` is one npm script, called by CI *and* the hook**, so they cannot
  drift into checking different things — the failure this whole session has been
  about, applied to the checkers themselves.
- **The hook is VERSIONED at `scripts/hooks/pre-push`, install with
  `scripts/hooks/install.sh`.** `.git/hooks` is untracked, so a fresh clone had
  neither protection and nothing said so — including the v1-push refusal this
  file describes as enforced.
- **Testing a hook: `echo x | hook | grep` reports the exit of the `echo`.**
  The first run of these tests showed all six cases green when none of them had
  been read, with the refusal text visibly on screen.

**`npm run verify` runs what CI runs** (typecheck, lint, build). To reproduce
CI exactly, move the env file aside first:

```
mv .env.local .env.local.bak && npm run verify; mv .env.local.bak .env.local
```

**Check `gh run list --workflow=ci.yml` after pushing, not only the deployment
status.** **But `gh run list` LIES BY OMISSION (2026-08-21).** Five commits
merged and `gh run list --workflow=ci.yml` showed nothing newer than the
previous day, and `--commit=<full sha>` returned an empty list for every one of
them. That reads exactly like CI never fired, which is the failure this section
exists for, and it sent a session hunting a broken workflow file, disabled
Actions and a billing cap. **All five were green the whole time, on both Node
22 and 24.** The listing endpoint was simply stale.

**Ask the COMMIT what checked it, not the workflow what it ran:**

```
gh api repos/rupashverz/verz-company-brain-v2--MIRA2.0/commits/<full-sha>/check-runs \n  --jq '.check_runs[] | "(.name) (.status) (.conclusion)"'
```

That is the same shape as the trap already recorded here about short shas: an
empty list from a listing command is not evidence of absence. Prefer the
check-runs API, and only treat a genuine `total_count: 0` as no CI. A green deploy with a red CI means the code works with credentials and
would not build without them. Those are different claims, and this repo has
chosen to care about the second.

**WRITING `[skip ci]` IN A COMMIT MESSAGE SKIPS CI, EVEN WHEN YOU ARE ONLY
TALKING ABOUT IT (2026-08-19).** Three commits that *discussed* the token in
their message body — one whose subject line was literally "`[skip ci]` does not
stop Vercel here" — silently produced no CI run at all. GitHub Actions matches
the token anywhere in the message, subject or body, and a skipped run is not a
failed run: `gh run list` simply has nothing for that SHA, which looks
identical to not having looked yet.

- **Name it as "the skip-ci token" in prose.** Never write the bracketed form
  in a commit message unless you actually intend to skip.
- **`gh run list --commit` needs the FULL sha.** A short sha returns an empty
  list, which reads as "no CI run" for a commit that ran fine — this was
  briefly mistaken for a second bug while diagnosing the first.
- The fix for an already-skipped commit is a fresh commit with a clean
  message; there is no run to re-run, and `ci.yml` has no `workflow_dispatch`.

## THE BACKUP JOB'S IDENTITY CLOBBERED THE REPO'S, AND FROZE PRODUCTION (2026-08-19)

**Fifteen commits merged, CI green on every one, and NONE of them deployed.**
Production served a build from 01:02 while a full day's work continued against
it. The Vercel commit status said `failure` the entire time; nobody read it,
because CI was green — and CI is the check this repo trained itself to trust.

`readyState: BLOCKED` from the Vercel API, and the cause is one line of git
config: `user.email` in this repository was **`backup@users.noreply.github.com`**,
the identity `.github/workflows/daily-backup.yml` sets for its own commits to
the orphan `backups` branch. Correct there; catastrophic here. **Vercel's Hobby
plan will only build a commit whose author is the team owner**, so every commit
authored by the backup bot was refused before a build ever started —
`Builds: . [0ms]`.

**This file predicted it exactly and it still cost a day.** From the GitHub
auto-deploy section: *"If a fresh clone/session ever resets local git config,
redo this before assuming a future deploy failure is App-access-related again
— check the commit author first."* Right, written down, and unread.

- **`git log --format=%ae` IS THE FIRST DIAGNOSTIC for a deploy that never
  ran.** A build that fails has logs; a build never allowed to start has none,
  and that absence is the signal. Chasing build errors finds nothing.
- **A green CI does not mean a deploy happened.** They answer different
  questions: CI builds without credentials, Vercel builds and *ships*. Check
  `gh api repos/.../commits/<sha>/status` after pushing — which this file
  already instructs, and which quietly stops being done once CI goes green.
- **The correct identity is `87367518+rupashverz@users.noreply.github.com`
  with name `rupashverz`** — GitHub's own pre-verified noreply address for
  that account.
- **A worktree shares the repository config**, so fixing it in either place
  fixes both, and breaking it in either breaks both.

## npm run build, NOT tsc --noEmit (2026-08-17)

**A deploy failed because I typechecked instead of building.** `next build` also
runs eslint, and the first failure was purely a lint-directive error that
`tsc --noEmit` cannot see: an `eslint-disable-next-line` naming a rule this
project does not configure. **Next treats an unknown rule name inside a disable
directive as a build error, so a COMMENT broke the build.**

Three attempts to type one parameter, each failing differently, all in
`readFixtureDates()`:

1. `eslint-disable` for `@typescript-eslint/no-explicit-any` — rule not
   configured, unknown rule in a directive is an error.
2. A hand-rolled structural type for the query chains — tsc reconciled it
   against the real Supabase client and hit *"Type instantiation is excessively
   deep and possibly infinite"*.
3. A loose parameter with no directive. Builds.

Importing `SupabaseClient` was never available: `eval-suite.ts` is loaded
directly by raw Node for the CLI suite, so a path alias in it breaks that
outright.

**Run `npm run build` before pushing anything that touches lint surface.** The
thing that needs to be true is that the DEPLOY succeeds; typechecking is a proxy
for it, and this is the failure mode where the proxy and the truth diverge. Also
check the commit status after pushing — the failure was visible only because of
that, and stopping at "pushed" would have reported a broken deploy as fine.

## ONE IMPLEMENTATION OF "WHAT DATE IS CORRECT", TWO CALLERS

`readFixtureDates()` lives in `lib/brain/eval-suite.ts` beside the questions it
serves, and both the CLI suite and the console Test button call it. When the CLI
fix was written inline first, the console kept using the drifting intervals — the
same prompt would have scored 9/9 from the command line and 8/9 on screen, with
nothing to say which was lying. **Two sources of truth for what counts as a
correct answer is the failure this repo keeps re-learning**, and it was recreated
an hour after being fixed.

## SPACING AND CASE MUST NOT DECIDE WHETHER A CLIENT EXISTS (0057, 2026-08-17)

Rupash asked MIRA about **"CareCorner"** and was told nothing was on file. The
client is there — project name **"Care Corner"**, filed against the contact
**Gabriel Yue** — and only the spelling with a space found it.

**THE HALF-FIX IS WHAT HID IT.** `search_clients` already de-spaced a
MULTI-WORD query so "Care Corner" could reach `carecorner.org.sg`, and that made
the whole de-spacing problem look handled. It ran **one way only**: a
single-word query was passed through untouched, so `ilike '%CareCorner%'` was
compared against the stored text "Care Corner" and could not match. **One
direction of a two-way problem reads as solved until somebody types it the other
way round.**

`searchable_name()` + generated columns on `clients.name`,
`maintenance_plans.project_name`, `contacts.full_name` and
`client_aliases.alias`, each with a **pg_trgm GIN index** because every one is
queried as `%needle%` and a btree cannot serve a leading wildcard.

- **Generated columns, not `replace()` in the query** — the same call as
  `websites.domain` in 0009–0012. A normalisation living in application code is
  one a future read path can forget, and then two callers disagree about whether
  a client exists. Stored beside the value it derives from it cannot drift, and
  it indexes.
- **The query goes through the SAME function the columns are generated by**, so
  the two meet in the middle rather than one being bent toward the other. That
  covers every combination at once instead of the one that was reported.
- **Unconditional, unlike `nameAsDomain`.** That one's multi-word guard exists
  because a bare common word against 3,583 DOMAINS floods the result (`%group%`
  hits 60+). These match NAME columns under the same 15-row cap the plain
  `ilike` already had.
- **Four eval cases, not one:** `CareCorner`, `Care Corner`, `carecorner`,
  `Care-Corner`. Testing only the spelling that already worked is exactly how
  the one-way de-spacing survived.

## A RATIO NEEDS BOTH SIDES DRAWN FROM THE SAME POPULATION (2026-08-30)

Three times now, two real numbers have been divided into a figure that meant
nothing, and each time the ratio was the thing that got quoted and acted on.

| The ratio | What was really being measured |
|---|---|
| `used + bal = man_hours` reconciles on 2,063 of 3,220 — "36% drift" | **1,154 of the 1,157 hold no hours data at all.** Real drift is 3 rows |
| fan-out costs **10.9x** a single-agent answer | Fan-out only ever fired on complex multi-subject questions. Same question, like-for-like: **2.15x** |
| `find_client` 615 calls, specialists "never" | The 615 span three weeks; the specialists shipped 2026-08-29. Since then: **5 of 77, 6%** |

Every one of those numerators and denominators was correct. What was wrong was
dividing them, because the two sides could not have been produced by the same
population — different question shapes, different date ranges, different rows.

**Before quoting a ratio, ask what would have to be true for both sides to come
from the same population, and check it.** The fix is always the same: hold the
varying thing constant. For the fan-out figure that meant measuring 28 runs of
ONE question instead of 79 different ones; for the tool counts it meant
counting from the day the tools existed.

**It is a more dangerous error than a wrong number, because both inputs survive
scrutiny.** Anyone checking the arithmetic finds it correct. `docs/ROADMAP.md`
16.F.28.3 has the third instance in full.

## LATENCY — 96% OF THE WAIT IS THE MODEL, AND I WAS WRONG ABOUT WHY (2026-08-17)

Rupash: *"it takes 10-20 seconds for MIRA to answer simple questions and this is
not right as users will not wait till then."*

**Measured, not guessed.** The database is **4%** of the wait: median 1.3s
across all tools (`search_clients` 543ms, `client_360` 1.2s). The other 96% is
the model, across sequential round trips — classify, decide to search, decide to
load, write. Real human questions median 7.8s with a **p90 of 38s**, so it is
the tail being felt, not the typical case.

**THE ROUTING-OFF RECOMMENDATION WAS REFUTED BY TEN MINUTES OF MEASUREMENT.** I
argued the complexity classifier was a fourth model call costing ~7s to save a
few cents. That was ARITHMETIC — total minus tool time, over four calls — and
the flaw was assuming every model call costs the same. It does not: the
classifier sends a tiny prompt and returns one word; a reasoner turn carries the
whole conversation plus tool results. On three identical questions:

| | Model | Median | Cost / 3 questions |
|---|---|---|---|
| routing ON | kimi-k2.6 | **28.2s** | **$0.0279** |
| routing OFF | kimi-k3 | 31.9s | $0.1094 |

**Slower AND 3.9x dearer. Routing stays on.** Also corrected: I had said the two
models were the same speed, from aggregate medians over *different question
mixes* — not a comparison. On identical questions k2.6 is genuinely faster, so
the cheap tier already buys speed as well as money.

**Failover is independent of routing**, verified before touching it: `ESCALATION`
is a fixed tier map and `loadChains()` orders by `models.fallback_order`. The
toggle only picks which tier a question STARTS on.

`node scripts/measure-latency.mjs --label <name>` is the harness. Three fixed
**simple-shape** questions — the only shape routing changes — run against live.

**Closed off by measurement, do not re-propose:** parallel tool execution
would help **6% of rounds**; answers already median 296 chars; prompt caching
already serves 3,328 of 3,446 tokens. **What is left is `docs/ROADMAP.md`
§6.16.5-6.16.8** — a rules-based fast path for common question shapes, a
pre-emptive first lookup, a reasoning-effort cap (unverified against
Moonshot's API), and splitting fast/strong across turns.

**"DEPLOY REGION IS ALREADY `sin1`" WAS WRONG — IT CONFLATED THE EDGE WITH THE
FUNCTION (corrected 2026-08-25, roadmap 16.B.16.6).** This bullet used to list
deploy region alongside the other closed-off items above; it does not belong
there. `X-Vercel-Id` on every production sample reads `sin1::iad1::<hash>`,
format `<edge>::<function>`: the EDGE PoP is Singapore, matching Supabase, but
the FUNCTION — where every database round trip in this section actually
executes — runs in `iad1` (Washington, D.C., US East). Re-verified live,
5 of 5 samples against production, the same result 16.B.16.6 first found on
both v1 and v2. `sin1` = `ap-southeast-1` = Singapore and `iad1` = `us-east-1`,
confirmed against Vercel's own region list, not assumed from the codes.
`apps/web/vercel.json` sets no `regions` key, so Vercel's default-for-new-
projects (`iad1`) applies silently — **a Vercel region is a dashboard/deploy-
config setting, not something a file-copy fork carries over from where its
parent happened to land.** ~260ms of every round trip in this section is this,
not the database and not the permission layer.

**The fix is prepared, not applied.** `docs/ROADMAP.md` 16.B.16.6.1 already
reserves this decision for Rupash — moving where real client data (records,
contacts, contract values) is processed is a data-residency call, not one a
latency argument alone settles, however well-diagnosed. That ruling stands;
this correction only removes the wrong "already `sin1`" claim it was sitting
next to.

**Rupash's benchmarking spec is §2.9**, and today is the argument for it: every
model must run the SAME scenarios, repeated ~3 times because identical questions
measured 21.9s to 39.5s, with **pass rate beside latency so a fast wrong model
can never win the order**.

## IN A GROUP, MIRA ANSWERS ONLY WHEN @-MENTIONED (2026-08-17)

Rupash watched MIRA react to a message Maria had addressed to **Poonam**:
*"MIRA should only react and give answer once anyone in the group tag MIRA and
ask question."*

**There was no mention check at all.** Every text message in an approved group
was treated as a question — reacted to, sent to the reasoner, and billed.
Maria's list of five ticket numbers became "the question", helped along by
`cleanQuestion` stripping `@Poonam Gaba` out of the text before anything looked
at it.

- **Compared on `open_id`, never on name.** A name match breaks the moment the
  app is renamed and would fire for anyone the tenant happens to call MIRA.
  `getBotOpenId()` reads `/open-apis/bot/v3/info` once and caches for the
  process lifetime — a bot's open_id is fixed.
- **The gate sits BEFORE the group-approval check, and that ordering is a second
  bug.** The approval check *replies* when a group is not approved. Behind the
  mention gate, MIRA would have answered every message in an unapproved group
  with "I'm not set up to work in this group yet" — one unapproved group turning
  into a stream of refusals aimed at people who never addressed her.
- **Fails closed.** No verifiable bot id means no answering in groups. DMs are
  untouched: `chat_type === "p2p"` is Rupash alone and needs no tag.
- A group message that mentions somebody else logs the mention **shape** (ids
  only, never text), because the gate rests on `mentions[].id.open_id` existing
  and a change there would silence MIRA in a way indistinguishable from nobody
  asking.

**...EXCEPT INSIDE A THREAD SHE IS ALREADY ANSWERING IN (2026-09-02). The rule
above still holds for every message that starts something; it does not hold for
one that continues.** Rupash: *"when somebody tag MIRA in the group then MIRA
reply in thread and then when the same person reply in the same thread where
MIRA reply without Tagging MIRA then MIRA doesn't reply."*

**This is the SECOND side effect of this gate, and the fix for the first is why
it survived.** 2026-08-18 found the gate silently eating group FEEDBACK and
fixed it for feedback specifically — `detectFeedback` had to return a token
before the exception applied. So inside one thread the gate let "thanks" through
and dropped "and what about the hosting?", from the same person, seconds apart.
Both are one defect: **the gate decides "is MIRA being addressed?" from a single
message in isolation, and inside a thread she is already answering in, the
THREAD is the address.** Nobody re-introduces themselves to continue a
conversation they are in.

- **Four conditions, all required, failing closed on each**: a threaded reply;
  an ANSWERED turn somewhere in that thread, in that chat; by the SAME person;
  within `THREAD_FOLLOW_UP_WINDOW_MINUTES` (240). Feedback keeps working as a
  strict subset, and which of the two a message is stays `detectFeedback`'s
  call, made once further down, not re-decided at the gate.
- **SAME PERSON is a deliberate narrowing.** A colleague joining somebody else's
  thread may be addressing MIRA or may be addressing the asker. Widening is one
  clause; un-widening means having already answered messages nobody sent.
- **Widening the query fixed a second, latent bug.** The feedback version
  matched the thread ROOT alone, so its 30-minute window ran from the OPENER: a
  thread older than 30 minutes could not be rated on its newest answer at all.
  Root OR any reply measures from the last thing MIRA actually said.
- **240 is measured and the constant states the measurement's limits** — p50
  5.7 min, max 107, and 30 minutes would have dropped 2 of the 6 follow-ups on
  record. **The sample is CENSORED**: those 6 got through, so they were tagged;
  every follow-up this bug ate left no row, the same blindness the feedback gap
  had.
- **`npm run eval:thread-follow-up`, and it was run against the OLD deploy
  first** — cases 1-2 passed and case 3 failed, reproducing the report against
  production. That ordering is not optional here: read the next section, where
  this same gate once shipped refusing MIRA herself with both refusal cases
  green.

**TOKENS ARE UNREACHABLE WITHOUT PASSING THREE GATES.** Rupash asked directly,
worried that an unauthorised person could make MIRA spend money by provoking
refusals. Traced and confirmed: the model is reached only after (1) MIRA was
@-mentioned, (2) the group is approved, and (3) the asker is on the whitelist
and under the rate limit and daily cap. **Every refusal is a hardcoded string** —
no model produces them. The order is deliberate and commented in
`/api/brain/ask`: the limit check runs *"BEFORE the reasoner, because the whole
point is not to spend the money."* An unauthorised person adding MIRA to a group
gets one line and MIRA **leaves the chat**, and the group is recorded `blocked`
so the message path refuses there even if the exit call fails.

**The acknowledgement is a NAMED LINE, not an emoji reaction (2026-08-17).**
`🔎 MIRA is on it...`, Rupash's wording after seeing the reaction in a real
chat. The reaction was chosen for being quieter — it attaches to the message
instead of adding a line — and that argument does not survive contact with a
busy group: Lark reactions come from a fixed vocabulary, so "OnIt" rendered as
an emoji saying nothing about who reacted or why. **An unexplained emoji is not
a quieter acknowledgement, it is an ambiguous one**, and removing ambiguity
during the 20-40 second wait is the entire purpose of the step. It also drops a
dependency on `im:message.reaction`, so the acknowledgement no longer has two
behaviours depending on which scopes happen to be released. `reactToMessage`
remains in `lib/integrations/lark.ts`, unused and marked as such.

## `larkGet` UNWRAPS `data` — TWO ENDPOINTS DON'T HAVE ONE

**The mention gate shipped refusing everything, including MIRA herself**, and it
looked like a working fix.

`larkGet` returns `body.data`, correct for nearly every endpoint here.
`/open-apis/bot/v3/info` answers `{code, msg, bot:{…}}` **with no `data` field**,
so the read came back `undefined` — silently, because undefined is an ordinary
"not found" everywhere else. The gate then did exactly what it was designed to
do with an unknown bot id and failed closed.

Now split: `larkGetEnvelope` (full body) and `larkGet` (`body.data`, unchanged
for existing callers). **Check whether a Lark endpoint nests its payload under
`data` before reading it through `larkGet`.**

**THE LESSON IS THE TEST ORDER, NOT THE UNWRAPPING.** Both refusal cases passed
first — a group message mentioning someone else, and one mentioning nobody —
and those passing is what made it look finished. **A gate that correctly refuses
everything is indistinguishable from a gate that works.** Test the case it is
supposed to LET THROUGH, and test it against production, before believing it.

## RULE S5 WAS BROKEN TWICE IN THE FILE THAT DOCUMENTS IT (2026-08-16)

Rupash asked MIRA for the contact at `pactrims.org` and got one email. The Lark
record shows two. **1,050 contacts were missing.**

```js
const emails = parseEmails(row["Email Address"]);   // parses ALL of them
if (clientId && !clientContacts.has(clientId)) {    // <- first ROW wins
  clientContacts.set(clientId, { email: emails[0] })// <- first EMAIL wins
}
```

`parseEmails` was right all along; the caller discarded the rest. And the
has-guard meant only the first row of a Lark family produced a contact at all.
Both shapes are named in S5 — *"any `if (!map.has(key))` over a one-to-many is a
data-loss bug until proven otherwise"* — in the very file containing them.

**Measured before fixing, because the shape of the data decides the fix:** 818
service lines across 682 clients carry more than one POC email, and they are
**not one person with two addresses** — `dickson.teo@` and `albert.wong@` at
aprentalshk.com, `leowcailing@gmail.com` and `pa.engleeho@proinvest.com.sg`.
Different people, one of each pair invisible to search, `client_360` and MIRA.

**Nothing had been lost from Lark.** `service_lines.poc_emails` held the full
list the whole time because rule S2 (capture unmapped fields by exclusion) did
its job, so the fix was a re-run rather than a re-import. That is S2 paying for
itself.

**The first address keeps the POC name; later ones take theirs from the local
part** — the same fallback the file already used when no POC name exists.
Naming the second contact "Kim Teo" would assert that Albert Wong is called
Dickson Teo, and an unpolished name beats a false one. `role`/`is_primary` now
come from the contact instead of being hardcoded, which had been marking every
colleague as the primary.

**Writing a rule down does not enforce it.** Grep for `[0]` and `!map.has(` over
any collection whose source field can hold a list, and *count the multi-valued
rows* before assuming there are none.

## A CONFIG KEY ENTERS THE TABLE ONLY IN THE CHANGE THAT ADDS ITS READER (2026-08-23)

§13 for columns, applied to configuration. Adopted with 15.2.2, which existed
because three keys had been seeded on `channels.config` in migration 0029 and
**not one of them was ever read**:

| key | what actually decided it |
|---|---|
| `dm_policy: "super_admin_only"` | `MIRA_DM_ALLOWED_OPEN_IDS`, a hand-typed env var |
| `reply_in_thread: true` | `chat_type === "group"`, hardcoded |
| `acknowledge_receipt: true` | nothing — the line was unconditional |

All three behaviours sat hundreds of lines apart in the Lark webhook while the
row said otherwise and nothing compared the two. Same family as `client.money`
gating nothing and `model_providers.status` changing nothing: **a control that
looks configured and is not.** Worse than an absent setting, because somebody
reads it and believes the system is doing what it says.

- **When you wire a key, default to what the code did YESTERDAY**, not to what
  is safest. A row with no config must behave exactly as it did, or the change
  is a behaviour change wearing a refactor's clothes. That is why `dm_policy`
  defaults to `allowlist` — the env var is what governed before — and not to
  the stricter `super_admin_only`.
- **An unrecognised value must fall back to the strict path, never the open
  one.** `dm_policy: "everyone_please"` reads as `allowlist`, not as `open`.
- **Resolve identity rather than storing it.** `super_admin_only` reads
  open_ids from `employees`; a Lark open_id is scoped PER APP and a typed list
  goes stale silently — which it has already done here once, when the tenant
  moved to MIRA 2.0. Verified before switching: the env var held **exactly** the
  id the lookup returns, so the change was provably behaviour-preserving.
- `npm run probe:channel-resolver` asserts that equivalence on every run, so
  the day they diverge is the day somebody is told, rather than the day a DM is
  silently refused.

## THE MIGRATE-BEFORE-DEPLOY WINDOW — rule S6 pointed the other way (2026-08-23)

`supabase db push` is manual and lands immediately. Vercel builds and ships a
minute or two later. **Every schema change with a matching code change has that
gap, and anything arriving inside it is written by the OLD code against the NEW
schema.**

Found by checking a backfill rather than trusting it. 0099 rewrote
`ai_conversations.channel_key` from the kind to the real `channels.key`, ran
correctly, and the distribution afterwards read:

```
mira-api    535
mira-lark    60
mira-web      4
api           2     <- still the old value
```

Two questions arrived in the ninety seconds between the migration and the
deploy. Closed by 0100.

- **This is rule S6 in mirror image.** There, a one-off fix ran and the SYNC put
  the old values straight back. Here, the fix ran and the WRITER had not yet
  stopped producing them. Same question either way: **what is still writing the
  thing you just fixed?** — and one of the answers is "the previous deploy, for
  another ninety seconds".
- **Re-run the backfill after the deploy goes green, or write it as its own
  migration.** A migration is better than a one-line UPDATE even for two rows:
  it is how the next person learns the window exists, and it replays safely
  against a restored snapshot.
- **Do not "fix" it with a CHECK constraint.** Forbidding the old shape would
  have REFUSED those two writes rather than mis-recording them — and a failed
  insert on `ai_conversations` means that turn's cost never reaches the spend
  cap (15.1.4). **A slightly wrong value beats a lost row on a logging table.**
- The order cannot simply be reversed, either: deploying code that writes a
  column before the column exists fails outright. Additive-migration-first is
  correct, and the window is the price.

## A ONE-OFF DATA FIX THE SYNC WILL UNDO IS NOT A FIX — now rule S6

The first run of the contact fix took integrity checks from 15/15 to 14/15:
**138 service lines whose website belongs to a different client.** That count was
0 that morning — `fix-service-line-owners.mjs` had corrected exactly this — and
the sync put them all back the same evening.

`clientId` is resolved once per Lark **family**, which was correct when one
family meant one client. **The bundle split ended that**: "Yeo Law" was holding
Divorce Bureau, HCLI was holding SGLN.HCLI, separated on Rupash's own
instruction. The family client then pulled every line back to the root while the
websites stayed with the children.

Same shape as the merge that undid itself until `client_aliases` existed. The
invariant now lives in the sync: **a line follows its own website's owner**,
falling back to the family only when it has no website. The website link is
evidence; the family link is an inference.

**After repairing data, ask what will recreate it — and run the sync to find
out rather than assuming.** Unplanned bonus: Laravel↔Lark bridging went 96.4% →
**100.0%**, 1,356/1,356 shared domains on one client.

## `tickets.updated_at` NEVER MEANT WHAT THE SYNC INTENDED (2026-08-16)

`sync-freshdesk.mjs` wrote `updated_at: t.updated_at` to mirror Freshdesk's own
timestamp. It never landed: **`trg_set_updated_at` (0001, re-applied in 0002)
fires BEFORE UPDATE and overwrites it with `now()`.** So the column has always
meant "when we last wrote this row", and Freshdesk's real update time was
discarded on arrival.

Two consequences. Nobody could ask when a ticket last changed — every row said
"last night". And **the sync rewrote ~15,000 rows nightly changing nothing**:
comparing two backups a day apart, 29,966 of 30,005 tickets differed and
`updated_at` was the only field that had changed on any of them.

Fixed by 0056 (`tickets.source_updated_at`, the same split as
`knowledge_documents.source_synced_at`) plus change detection in the sync.
Proven by running it twice: **run 1 — 14,990 changed; run 2 — 0 changed, 14,990
skipped.**

**Timestamps compare as INSTANTS, not strings.** Postgres returns `+00:00` where
Freshdesk sends `Z`; string equality would have called every row different and
defeated the whole point while reading as correct.

**The trigger is not the bug and stays.** "When did WE last write this" is what
`updated_at` means on every table here. What was missing was somewhere to put
the source's own value.

## POSTGREST FAILS SILENTLY ON A BAD COLUMN NAME — it cost four bugs in one day

`select("a, b, nonexistent")` returns an **error**, not a partial result — and
if you do not check `error`, `data` is null and it reads as "no rows". Four
separate times on 2026-08-16:

- The Overview asked for `models.active` (the column is `status`) and would have
  reported zero unpriced models forever while appearing to have checked.
- A verification query asked for `service_lines.domain` and returned "0 service
  lines" for a client with nine — which produced a **confidently wrong
  statement to Rupash** that the merge script disagreed with the database.
- Two more of the same shape while checking split results.

**Always destructure `error` and check it.** This is the same family as the
1000-row `.select()` cap: a wrong answer that arrives looking exactly like a
right one. Both traps are now in every script written since.

## THE ADMIN CONSOLE — Rupash's list, all seven items (2026-08-16)

- **The super admin is untouchable.** They were not before: `guard_last_super_admin`
  (0029) only refused to remove the LAST one, so with two super admins either
  could move the other onto a lesser role, and the API listed `set_role` as
  permitted. Now refused in three places — the dropdown is not rendered, the
  route refuses, and **a database trigger refuses (0055)**. Only the trigger is
  a boundary; the other two are courtesy.
- **Activate / deactivate**, with `active_locked` (0055) so the nightly Lark
  sync leaves a hand-set person alone. Without it an admin deactivating someone
  at 10am would find them back at 2am. "Hand back to sync" is the undo.
  **Inactive ≠ Suspended**: inactive means NOT HERE (the resolver never finds
  them; MIRA says "you're not on the staff list"), suspended means here but not
  allowed.
- **Dashboards** at `/admin` and per-agent. Four questions, not row counts: is
  anyone using it, are the answers good, what is it costing, what needs
  attention. **Machine traffic is separated from people** — the first run
  reported 289 questions when real human usage was 37; the rest were eval runs
  on the `api` channel. A dashboard that overstates its own success is worse
  than none.
- **Search / sort / paging** where the list is big enough to need it: People
  (126, pages at 25), Knowledge, and Platform's questions. **Deliberately NOT on
  Models (2 rows), Roles (9) or Assistants (1)** — paginating a two-row table is
  ceremony.
- **Per-record history** at `/admin/platform/history?table=…&id=…`, showing the
  FIELD DIFF (`role_key: staff → maintenance`) rather than the event name. One
  generic page, because the audit rows are identical whatever they describe.
- **Nightly backup to GitHub**, 01:00 SGT, onto an orphan `backups` branch, with
  a Lark message either way. **NOT gzipped, deliberately** — git is a delta
  store, so uncompressed ndjson in stable row order costs a few hundred KB a day
  where a tarball would cost the full 5.9MB. **This puts real client data in
  git**, reversing the git-ignore rule; flagged to Rupash as a decision.
- **Export** (CSV/JSON, allowlisted, paginated, audited) and **deliberately no
  CSV import** — every table has FKs, generated columns and triggers, so a
  generic importer either corrupts quietly or drifts from the real rules. The
  reason is on the screen rather than left as a gap.

## ESCALATION ROUTING — MIRA names the right person (0054)

Rupash's routing: maintenance questions to **Maria, Poonam, Akashdeep** (the
three Freshdesk agents); maintenance-plan renewals to **Jen**; domain, hosting,
SSL and email renewals to **Janice**; **Elly** as supervisor.

"Akash" matched two people in the directory. Resolved by an independent source
rather than guessed: Freshdesk's agent list has exactly three agents, and
Akashdeep Patel is one of them.

**A table, not a prompt constant** — people change roles, and a hardcoded name
means a deploy to fix a misdirected escalation. Appended to the system prompt at
request time so a prompt edit cannot delete it, and it sits in the cached prefix
so it costs nothing per question.

**Topic and reason are separate.** Elly is the route for RISK, not for
uncertainty: an answer MIRA is merely unsure about goes to the agents like any
other question. Conflating them would send her everything, which is the same as
sending her nothing.

## THE SOPs WERE ALREADY WRITTEN — they were in a Lark Wiki (2026-08-16)

R7 was never a writing job. `scripts/sync-lark-wiki.mjs` ingests **15 documents,
127 KB**: 14 SOPs from the Support Team Knowledge Base plus the Domain & Hosting
price table, which is a Lark **sheet** and needed its own reader.

- **Under Rupash's own lark-cli OAuth**, not MIRA's bot identity — the SOPs land
  in our database once and MIRA answers from there. ~~MIRA has no wiki scopes and
  should never need any.~~ **THAT LAST CLAUSE IS FALSE AS OF 2026-09-02, AND WAS
  ALREADY FALSE BEFORE ANYONE CHECKED (3.2.6).** Probed against
  `cli_aa0cc727d379ded2`: `wiki +node-get` and `wiki +node-list` BOTH already
  pass as the app — two of this sync's three lark-cli calls need nothing at all.
  Only `docs +fetch` (`docx:document:readonly`) and the price table's
  `sheets +workbook-info` (`sheets:spreadsheet:read`) are missing, and a
  bot-identity dry run walks the whole tree, finds all 14 documents and skips
  the 1 bitable correctly before failing on exactly those. **A documented
  constraint is a claim with a date on it**; this one stopped being true and
  nothing said so, which is the only reason the sync stayed manual.
  - **The nightly step exists** in `scheduled-sync.yml`, gated OFF on repository
    variable `LARK_WIKI_SYNC` until those two scopes are granted AND a version
    released — a job that is red nightly for a known reason trains everyone to
    stop reading it, which would bury 3.2.5's failure alerts.
  - **The identity switch is `LARK_WIKI_AS_BOT`, never `LARK_CLI_PROFILE`.**
    Gating on the profile is the obvious move and is wrong: `.env.local` sets it
    too, so the first local dry run silently switched identity and failed on a
    scope. `scripts/lark-identity.mjs` is the one place either sync decides.
  - **The user session is a 7-DAY ROLLING window, not a fixed expiry** — the
    refresh token moves forward each time it is used, so this sync keeps working
    only while somebody keeps running it by hand, and the first week nobody does
    is the week it stops. Recovery needs a browser Device Flow login, which is
    exactly what cannot happen on a runner.
- **Identity is the wiki node token**, so a rename in Lark updates the row.
- **Only what he pointed at.** That space also holds "Work In Progress" and a
  node literally called "Ignore".
- **A superseded document is marked, not deleted.** "(OLD) Service Level
  Agreement" is filed under the new one and ranks on the same words; it carries
  a SUPERSEDED line so it cannot be quoted as policy.
- **A merged banner row in a sheet is a CAPTION, not a header** — left in place
  it becomes the markdown header and strands the real labels in row two, which
  is exactly the shape a model misreads while sounding certain.

## THE LARK TENANT IS NOT JUST VERZ DESIGN — a standing sync rule

Confirmed against the real directory 2026-08-15, and Rupash's explicit
instruction afterwards: *"Good call on the external 5 staff and add this as a
rule in your sync."*

126 people in the tenant, in four groups:

| Where | Count | What they are |
|---|---|---|
| `@verzdesign.com` | 50 | Verz Design staff |
| Gmail carrying **"verz"** | 43 | the offshore team (`poonam.verz19@`, `vaibhavverz4@`) |
| `@verzconsulting.com` | 28 | sister company |
| `@dotsquares.com`, `@expericia.com` | 5 | **OUTSIDE COMPANIES** |

**An unrecognised email domain gets `suspended`, never the default role.** The
default is Staff, which reads client records, renewals, tickets and SOPs.
Handing that to a third-party development agency because they happen to share a
chat tool is not a decision a sync script may make silently.

`isExternalDomain()` in `apps/web/scripts/sync-lark-users.mjs` is an
**ALLOWLIST, and must stay one**. A denylist of known vendors fails open the
moment another agency joins the tenant — the new domain would quietly inherit
Staff. This way an unrecognised domain gets nothing until a human looks at it,
which is the direction every other decision in this system fails.

The Gmail rule is evidence, not a guess: all 43 personal addresses observed
contain "verz". It is deliberately a weak signal — someone it gets wrong lands
suspended and visible, rather than granted and invisible.

**If Verz acquires another domain, add it to `VERZ_DOMAINS`.** Do not widen the
rule to "any domain we have seen before".

## READ THIS BEFORE TOUCHING ANY SYNC

Two files carry the accumulated rules. Both exist because the mistake in
question was actually made here, on real client data.

- **`apps/web/scripts/merge-rules.mjs`** — the merge checkpoints (CP0–CP6)
  and the sync rules (S1–S5). Import `evaluateMerge`; do not re-derive any
  of it inline.
- **`apps/web/scripts/sync-verify.mjs`** — 15 integrity checks, run
  automatically at the end of all three syncs, exiting non-zero on failure.

The two identity rules underneath everything, both of which were wrong at
first and both of which Rupash caught:

1. **A CLIENT IS A COMPANY, NOT A CONTACT PERSON.** Laravel's `client_name`
   is frequently a person; `project_name` holds the company. Resolving
   identity on the person fused unrelated firms — 425 client records had
   absorbed 1,295 companies, the worst holding 22.
2. **A CONTACT IS IDENTIFIED BY EMAIL, NEVER BY NAME.** Rows named
   "Michelle" carry ten different email addresses at nine companies; 294
   client names cover more than one email.

And the verification discipline that found what code review could not:
**reconcile against the source, never against your own mapping.** Run
`reconcile-laravel.mjs` and `reconcile-lark.mjs` after changing either sync.
A test that imports the sync's transformation only proves the sync agrees
with itself — that is how a one-day date error survived on every row.

## The one architectural rule not to break

Never wire two external tools directly to each other (Lark → Dify, or
Freshdesk → Dify, etc.). Everything routes through this repo's own API
layer (`apps/web/app/api`) and data layer (`supabase/`). This is what lets
Dify, n8n, or the AI model vendor be swapped later without touching
Freshdesk/Laravel/Lark configuration. See `docs/ARCHITECTURE.md`.

## Current status (as of 2026-08-15, afternoon)

Everything below in "Built and verified" was actually run, not just written —
see git log for the session that did it. Earlier same-day CLAUDE.md claims
about a clean `next build`/`tsc --noEmit` referred to a sandbox that produced
the original scaffold zip, not a real machine; that distinction no longer
matters because this has since been genuinely built, deployed, and queried
end to end.

**Live infrastructure:**
- **Supabase project `verz-company-brain`**, ref `ykrlztftkfzpgulyulgk`,
  region `ap-southeast-1` (Singapore). Created via `supabase projects create`.
  All five migrations applied (`supabase migration list` confirms `local` ==
  `remote` on every row) and `seed.sql` run against it.
- **Deployed to Vercel**: https://verz-company-brain.vercel.app
  (`verz-ai/verz-company-brain`). Confirmed live by curling
  `/api/brain/client/00000000-0000-0000-0000-000000000001` against the
  production URL and getting back real data from the Singapore database, not
  just a successful build.
- Repo pushed to `github.com/rupashverz/verz-company-brain`, private, CI green.
- **✅ Auth layer is live**, `/` and `/api/brain/*` gated by middleware.ts.
  Supabase magic-link sign-in restricted to `@verzdesign.com`
  (`BRAIN_ALLOWED_EMAIL_DOMAINS`), re-checked server-side in
  `app/auth/callback/route.ts` — not just at the client-side `signInWithOtp`
  call — so a policy change can't be bypassed by a stale session. Confirmed
  in production, not just read: unauthenticated `curl` to `/`,
  `/api/brain/client/:id` and `POST /api/brain/ask` all correctly return a
  redirect/401. Machine callers (n8n, Dify, later) authenticate instead with
  an `x-brain-service-token` header checked against `BRAIN_SERVICE_TOKEN` —
  also confirmed: right token → 200, wrong token → 401. **One manual step
  still open**: Supabase's Auth → URL Configuration (Site URL +
  Redirect URLs) needs `https://verz-company-brain.vercel.app/auth/callback`
  and `http://localhost:3000/auth/callback` added by hand in the dashboard —
  not safely scriptable from here (see "Environment gotchas" below). Until
  that's done, magic-link emails will send but the link may not redirect
  cleanly back into the app.
- The Freshdesk and Laravel webhook routes' secret comparisons were
  `!==` on a raw string (timing side-channel); now `safeCompare()` in
  `apps/web/lib/auth.ts`, constant-time via Web Crypto rather than Node's
  `crypto.timingSafeEqual` — see "Environment gotchas" for why Web Crypto,
  not Node crypto, was the right call here specifically.
- **✅ GitHub→Vercel auto-deploy is live and confirmed**, as of commit
  `957a045`. Two separate problems, both fixed:
  1. The Vercel GitHub App had no access to this (brand-new) repo — fixed by
     Rupash under GitHub → Settings → Applications → Installed GitHub Apps →
     Vercel → Configure → Repository access. (Note: `gh api .../hooks`
     returning `[]` is **not** a reliable diagnostic for this — GitHub Apps
     don't populate classic per-repo webhooks at all, so that check proves
     nothing either way. Use the commit status instead:
     `gh api repos/.../commits/<sha>/status`.)
  2. Separately, Vercel refused to trust the commit author:
     `"description":"GitHub couldn't verify an account for the commit."` The
     repo's git config had `user.email` set to `aseem@verzdesign.com` early
     in the session — not a verified email on the `rupashverz` GitHub
     account. Fixed by setting `user.email`/`user.name` to GitHub's own
     `{numeric_id}+rupashverz@users.noreply.github.com` address, which is
     always pre-verified for that exact account. Every commit from `957a045`
     onward carries this. If a fresh clone/session ever resets local git
     config, redo this before assuming a future deploy failure is
     App-access-related again — check the commit author first.
  Root Directory is correctly set to `apps/web` (was wrongly `.` right after
  `vercel link`, which only mattered for CLI-triggered deploys; fixed via
  `vercel project update --root-directory apps/web`).

**Schema corrected against real sources, not the original guesses:**
- `0001_core_entities.sql` — `maintenance_plans` rewritten against Laravel's
  actual `maintenances` table (confirmed via `INFORMATION_SCHEMA.COLUMNS`
  against `seove573369_digitalverz_newdb`). the `service_credits` TABLE removed
  entirely — but **do not repeat the inference that came with it.** That note
  said "no period-based credit system exists at Verz", which is wrong.
  Rupash, 2026-08-15: **man-hours ARE service credits**, the same quantity
  under two names. The table was redundant because the concept already lives
  in the four man-hours columns on the maintenance record — it was never
  absent. See "Paid vs free service credits" below. **Laravel has no
  `clients` table** — client identity is denormalized onto every
  `maintenances` row; the sync must resolve `client_id` by matching
  `contacts.email`, not by a Laravel-side id — **and email alone isn't enough
  either**: real sample rows show `client_name`/`client_email` frequently
  `NULL` while `project_name`/`project_url` are populated almost everywhere.
  Rupash confirmed staff actually look records up by domain/company/client
  name, not email. Match `websites.primary_url` first, `client_name` as
  fallback, `client_email` as a bonus signal — not the primary key.
- `0006_maintenance_plan_corrections.sql` — two corrections caught *after*
  `0001` was already live, so they needed a real migration rather than an
  in-place edit (applied + verified against the live DB). `status` was wrongly
  declared `text`; Laravel's `maintenances.status` is `tinyint`, renamed to
  `status_raw int`. **CORRECTED 2026-08-24: `1` = active, `2` = ENDED.** This
  line used to read `2` = "Ongoing"-looking rows, which is backwards, and it
  was hedged as "not a confirmed full mapping" — so it read as a cautious guess
  rather than a wrong one. Settled against `end_date`, paginated over all
  4,544 rows: **605 of 609** status-1 rows have a FUTURE end date, **3,840 of
  3,848** status-2 rows a past one. `0001_core_entities.sql` still carries the
  old reading in its comment (roadmap 16.0.8.6). `maintenance_types` is a
  **real, confirmed 23-row lookup** — *also corrected 2026-08-24, this said 25;
  Supabase matches Laravel exactly, so it was stale documentation and never
  sync loss* — (id 21 = "WP Maintenance (Basic)", 15 = "Shopify
  Maintenance (Turquoise)", full list in `docs/DATA_SOURCES.md`) —
  `laravel_type_id` added alongside the denormalized `plan_type` title.
  **`type_of_hosting`/`type_of_projects` are still genuinely unresolved**:
  the requested `SELECT DISTINCT` came back with 43 bare integer pairs and no
  labels, and no lookup table exists anywhere in the database for either
  column — only the Laravel PHP source can resolve this, stored as raw ints
  (`hosting_type_raw`/`project_type_raw`) until then, not guessed at.
- `0005_service_lines.sql` — collapsed the `domains`/`hosting_plans`/
  `ssl_certificates`/`cloudflare_configs` split into one `service_lines`
  table, because the renewals data turned out to live in a **Lark Base**
  (not a plain Sheet, despite the `/sheets/` URL — see
  `docs/LARK_APP_SETUP.md`), where every record already has this shape. The
  parent/child hierarchy is a real `link` field (`Parent items`), not
  something to reconstruct. `Status` is a `formula` field computed by Lark
  from `Date of Expiry` — confirms, rather than just assumes, that `Status`
  is authoritative and `Renew Note` is commentary only.
- `0004_rls_policies.sql` — its RLS array is kept in sync with what actually
  exists; `service_lines` gets its own RLS block inside `0005` since it
  postdates `0004`.
- **Full Laravel database exported and its schema fully read**, 2026-08-14 —
  Rupash provided a full `mysqldump` (42MB, local-only at
  `C:\Claude\AI Transformation\seove573369_digitalverz_newdb.sql`, contains
  real plaintext client credentials in `activity_log` — **never commit it,
  never read/grep it broadly, schema-only extraction (`schema_only.sql`,
  local-only) is the safe way to inspect it**). All 33 tables' structure
  reviewed. Confirms every correction already made above and adds no new
  schema change — see `docs/DATA_SOURCES.md` "Full schema confirmed" for the
  remaining detail (mainly: the Laravel reminder system is more than an
  alert, it includes a PDF quote + e-signature acceptance flow).

**Reasoner: wired and verified end-to-end against real (seeded) data, not just deployed:**
- `apps/web/lib/brain/llm/` — `LlmProvider` interface plus a working
  Moonshot/Kimi adapter (`api.moonshot.ai`, verified live: `kimi-k3` returns
  correct tool calls). Selected via `BRAIN_LLM_PROVIDER` env var; the
  Anthropic adapter deliberately throws rather than being stubbed, landing
  with the eval suite in Phase 3 so the two can be benchmarked against each
  other on the nine v1 questions, per Section 5 of the programme plan.
- `apps/web/lib/brain/reasoner.ts` — a hand-written tool-use loop against
  `LlmProvider` (Anthropic's tool runner doesn't apply — the provider isn't
  pinned to Anthropic). Three tools in `apps/web/lib/brain/tools.ts`:
  `search_clients`, `client_360` (shares its query with
  `GET /api/brain/client/:id` via `lib/brain/client360.ts`, not duplicated),
  `knowledge_search`.
- **`BRAIN_REASONER=direct` now answers for real** — `POST /api/brain/ask`
  routes to this reasoner instead of the Dify-only 503. Verified against
  production with real questions: correctly pulled ABC Pte Ltd's man-hours
  (6 remaining of 10), domain expiry (18 Oct 2026) and proactively flagged
  the nearer SSL expiry (26 Aug 2026) unprompted; correctly retrieved the
  seeded Cloudflare-cache SOP via `knowledge_search`; correctly said "no
  match" for a nonexistent client instead of guessing. `BRAIN_REASONER=dify`
  still switches to the original Dify branch, contract unchanged, for
  Phase 4+.

**Lark: two identity paths, only one proven:**
- Exploration and one-off scripting work today via `lark-cli` under **user
  identity** (Rupash's own OAuth, keychain-stored) — this is what read the
  real Base structure and is documented in `docs/DATA_SOURCES.md`.
- The deployed app's **bot identity** path (`LARK_APP_ID`/`LARK_APP_SECRET` →
  `tenant_access_token`) is unproven for Base access — the one bot-identity
  scope tested needed a version-release approval, and was never retried with
  the `base:*` scopes. Don't assume it inherits what worked under user
  identity. See `docs/LARK_APP_SETUP.md` "Bot identity vs. user identity".
- The Lark base read so far is **explicitly a test base**, confirmed by
  Rupash, not production. Re-verify the field set against the real one before
  trusting it for import.

**Data sync architecture: pull vs push, and cadence — decided 2026-08-14 late night:**
- **Laravel**: pull, not push. `apps/web/scripts/sync-laravel.mjs` connects
  directly to a read-only MySQL user (cPanel-granted, SELECT-only) rather
  than Laravel pushing to an endpoint — deliberately, so no code ever needs
  deploying to the live production Laravel app, and no Laravel developer
  dependency exists for future schema changes. See `docs/DATA_SOURCES.md`
  and the memory file for the two duplication bugs found and fixed while
  building it.
- **Lark**: will be the same pull pattern (poll via API), for the same
  reasoning — renewal/expiry data doesn't change minute-to-minute, so
  polling is sufficient and Lark's own webhook/automation triggers would add
  real complexity (unproven bot identity) for no real freshness gain.
- **Freshdesk**: push, not pull — the one system actually built for
  real-time. Freshdesk's own automation rules fire a webhook on ticket
  create/update straight to `/api/integrations/freshdesk/webhook`. No
  polling needed here, by design, once wired up.
- **Xero**: pull, on-demand/periodic — read-only balance data that doesn't
  need to be fresher than daily.
- **Cadence, current state: manual/on-demand for every pull-based source.**
  Rupash chose this explicitly over standing up n8n early or a stopgap
  Windows Task Scheduler job, **while still verifying the data and the
  reasoner** — not a permanent decision. His own words: "we will need the
  proper sync maybe using n8n etc as it can't be manual." Scheduled sync via
  n8n (§3 of `docs/PROGRAMME_PLAN.md`: "scheduled jobs — morning
  domain/SSL/hosting checks") is the intended eventual mechanism for
  Laravel/Lark/Xero — revisit this once n8n is actually being stood up
  (Phase 4), not before, and don't let "it's just manual for now" quietly
  become the permanent answer.

**Real data is in the Brain now — Laravel, Lark, AND Freshdesk, 2026-08-14/15 night:**
- `apps/web/scripts/sync-laravel.mjs`: 1,961 clients / 2,548 websites /
  1,813 contacts / 4,537 maintenance_plans, direct read-only MySQL (cPanel
  `SELECT`-only user), confirmed idempotent (three consecutive runs, only
  the first wrote anything).
- `apps/web/scripts/sync-lark.mjs`: 2,134 more clients / 1,032 more
  websites / 6,211 service_lines, from the **test** base (still test —
  production swap pending, see below). Confirmed idempotent, and unlike the
  Laravel maintenance_plans upsert, this one deliberately re-upserts every
  record on every run (not skip-if-exists) so a status/note/date change in
  Lark is picked up on a later run rather than only captured once.
- **Both syncs resolve to the same `clients`/`websites` rows where the
  domain matches** — confirmed with a real client that has both Laravel
  maintenance history and Lark service lines, correctly merged by the
  reasoner into one answer (identified the client had churned, based on
  "Moved Out From Verz" notes on the Lark side combined with the
  maintenance history on the Laravel side). **This claim was true for that
  one spot-checked client and badly wrong as a general statement** — see
  "Laravel ↔ Lark bridging was broken at scale" below, fixed 2026-08-15.
  One correct example doesn't prove a sync step works; check the
  aggregate, not just the example you happened to pick.
- `apps/web/scripts/sync-freshdesk.mjs`: 14,991 tickets, 12-month backfill
  (Rupash's choice — full history is 30,000+ tickets against Freshdesk's
  own 300-page list-API cap). 11,389 (76%) resolved to a client. **The
  webhook route's original design assumed a `client_laravel_id` custom
  field that does not exist on this account** — confirmed against real
  tickets: Freshdesk's Companies feature exists but `company_id` is
  empirically null on every sampled ticket, and the one custom field that
  could carry a domain (`cf_domain_url`) is real but rarely filled in.
  What's actually reliable: many ticket subjects embed the client's domain
  (mostly automated notifications — security digests, site lockouts,
  uptime monitor alerts), with the requester's email domain as fallback,
  excluding Verz's own infra vendors (`INFRA_DOMAINS` — the monitoring
  service, hosting panel, registrar — which show up as the *requester* on
  notification tickets and are never the client). `/api/integrations/freshdesk/webhook`
  was rewritten to resolve the same way, so real-time tickets going forward
  match consistently with the backfill — **this logic is intentionally
  duplicated between the .mjs script and the TS route** (no clean shared
  import across that module boundary; both are commented to say they must
  stay in sync). **Still pending: Rupash needs to add a Freshdesk
  Automation Rule** pointing at the webhook — the one thing only he can do
  (Freshdesk admin UI), documented in `STATUS.md`.
- **All three syncs resolve to the same `clients`/`websites` rows where the
  domain matches** — confirmed with a real client whose maintenance history
  (Laravel), service lines (Lark) and support tickets (Freshdesk) all
  merged correctly by the reasoner into one client-360 answer, including
  independently flagging a recurring login-access pattern across tickets
  and a missing SSL/domain record worth checking before contact. This is
  the actual product the whole programme is built around, working
  end-to-end on real data across three systems, not a demo against fixtures.
- Current total: 3,053 clients (post-cleanup, see below), 3,583 websites,
  6,214 service_lines, 4,538 maintenance_plans, 30,001 tickets (each +1/+2
  for the `seed.sql` fixture, still present).

**Laravel ↔ Lark bridging was broken at scale — found and fixed 2026-08-15:**
Rupash explicitly doubted the domain-based cross-linking between Laravel
(active maintenance) and Lark (domain/hosting/SSL renewals), since they
track genuinely different things. He was right: only 22 of ~1,962 Laravel
maintenance clients were correctly linked to their Lark counterpart, and a
direct check of domains present in both systems found 304/308 (98.7%)
resolved to two different `client_id`s instead of one.

Root cause, confirmed against real data (`beautylanguage.com` — Laravel had
client "Suryadi", a contact person's name, per the already-known pattern;
Lark independently created a new client "Beauty Language"): `sync-lark.mjs`
only ever tried a `websiteByUrl` domain match on **top-level** (parent-less)
Lark records. Every child record just inherited `recordClientId.get(parentId)`
with no domain check of its own — but the real domain almost always lives
on the *child* row (the actual hosting/SSL/domain line), not the top-level
company-header row, which frequently has no domain field populated at all.
So the one signal meant to bridge the two systems silently never ran for
the majority of records.

Fixed by replacing the parent-cascades-to-children model with a two-pass,
family-based resolution: every Lark record's true root (`familyRootId()`,
same walk-up shape as the existing `depthOf()`/`rootDescriptionOf()`) is
computed first, records are grouped by root, and **every family member's
domain is tried against `websiteByUrl`** (root first, then children in
fetch order — first match wins) before falling back to name-matching the
root's own description. One client is resolved per family, not per record.
Re-ran the sync: correctly-linked clients went from 22 to 1,061; domains
present in both systems went from 4/308 to 289/304 correctly merged.

The old bug's ~1,255 now-orphaned duplicate clients (zero service_lines,
zero maintenance_plans, zero tickets after the re-sync) were cleaned up
with a new one-off script, `apps/web/scripts/cleanup-orphaned-lark-clients.mjs`
— only deletes a client if every contact/website still attached to it is a
verified duplicate of data that already exists correctly under another
client with real data; 1,046 met that bar and were deleted, 209 had unique
data not found anywhere else and were left alone, written to
`cleanup-needs-review.json` (git-ignored) for manual review.
`contacts`/`websites` cascade-delete with their client
(`ON DELETE CASCADE`, confirmed via `pg_constraint` before writing this);
`maintenance_plans`/`tickets`/`service_lines` are `ON DELETE NO ACTION`, so
Postgres itself would have refused the delete if this classification were
ever wrong and something with real data was still attached — a real
backstop, not just this script's own logic.

15 domains are still split after the fix — inspected all of them, and every
one shows Laravel's `client_name` holding one contact person's name across
what are, per Lark's data, genuinely different real companies (e.g.
"Karyn" spanning both `specialneedstutoring.com.sg` and
`agc-asiapacific.com`). This is the same root cause as the already-flagged,
explicitly-paused Ace/Vic dedup issue below, not a new bug in this fix —
fixing that (once Rupash gives the go-ahead, still on hold) should close
most or all of these too.

**`search_clients` broadened to match how staff actually search**
(`apps/web/lib/brain/tools.ts`), per Rupash's explicit spec: company name
(full or short), a contact person's name, website URL in any combination
of `https://`/`www.`/trailing-slash (normalized before matching, not
required to match exactly), project name, a contact's email, and —
searching one person's email also surfaces every other contact at the same
`@company-domain` ("client colleagues"). Previously only searched
`clients.name` and `websites.primary_url` as plain substrings. Verified
live against the exact Beauty Language/Suryadi case above (not just unit
logic) — a full URL with `https://www.` and a trailing slash, the bare
contact name "Suryadi", and a colleague's email address all now correctly
resolve to the one merged client and surface Laravel's maintenance plan,
Lark's hosting/SSL, and both systems' contacts together.
- 15 Laravel rows / 20 Lark rows / ~3,600 Freshdesk tickets left unlinked
  with a reason logged rather than guessed at — `sync-review.json` /
  `sync-lark-review.json` / `sync-freshdesk-review.json` (git-ignored,
  regenerated each run; Freshdesk's unresolved count is mostly internal or
  one-off tickets from people not yet in the system, not a matching
  failure).
- The Lark base Rupash pointed this at, while still called "test," turned
  out to hold 6,211 records of what looks like genuine client data (real
  emails, phone numbers, addresses), not placeholder content — confirmed
  with him before importing all of it. **Still pending: swap to the actual
  production base** once he provides it — one-line `BASE_TOKEN`/`TABLE_ID`
  change in `sync-lark.mjs`, not a rebuild.

**Schema/logic audit after Rupash pushed back — 2026-08-15 afternoon, later:**
He asked why `plan_type` still looked like text, why `clients.laravel_client_id`
was null everywhere, and to "deep dive the database and do the fixing
properly on all tables (not just this logic but all logic)". Checked every
claim against the live DB rather than defending prior work. Findings:

- **`plan_type` was already correct** — `laravel_type_id` is populated on
  all 4,538 rows with a real FK to `maintenance_types` (0007/0008), and 0
  rows disagree with the lookup. What he was seeing is the denormalized
  `plan_type` text sitting alongside it. Made the ID genuinely
  authoritative at READ time too: `client360.ts` now embeds
  `maintenance_types(id, title)` and resolves `plan_type` from the join,
  dropping the embedded object from the response so callers get one value,
  not two that can disagree.
- **`clients.laravel_client_id` / `websites.laravel_project_id` were
  structurally impossible to populate, and are now dropped** (migration
  0010). Verified against the real Laravel schema: `maintenances` has no
  client id and no project id column — only `client_name`/`client_email`/
  `client_mobile` — and Laravel has no `clients` table at all. Both columns
  were 0% populated (0/3053, 0/3583) yet 0001's comments and
  `docs/DATA_MODEL.md` both called them "the join keys back to Laravel", so
  code had every reason to trust them. Two things already did:
  `app/api/integrations/laravel/sync/route.ts` (a push endpoint from the
  original scaffold, superseded by the pull-based script, upserting on
  those columns, and silently swallowing every write error — **deleted**),
  and a `client360.ts` lookup fallback that could never match. The real
  Laravel join key is `maintenance_plans.laravel_maintenance_id`
  (4,537/4,538 populated) and is untouched.
- **`websites.primary_url` was stored in every format at once** — 230 rows
  with literal markdown link syntax leaked from Lark's ndjson export
  (`[www.x.com](http://www.x.com)`), 2,217 with a protocol, 782 with
  `www.`, 1,985 with a trailing slash, some holding several urls in one
  field, and some holding free text that is not a url at all ("Mobile App",
  "All Multi9 projects", "Released Live app in App Store"). This is exactly
  the permutation list Rupash described staff searching by. Fixed
  structurally rather than in application code: `canonical_domain()` is now
  an IMMUTABLE Postgres function and `websites.domain` a **generated
  column** built on it (0009 → 0011 → 0012), so it cannot drift from
  `primary_url` and no read path can forget to normalize. It returns NULL
  for free text — important, because "Released Live app in App Store" used
  to reduce to `released` and behave as a shared domain, false-matching two
  unrelated clients. Search and both syncs now match on this column.

**Sync integrity is now enforced in code, not by remembering
(`apps/web/scripts/sync-verify.mjs`)** — Rupash's explicit ask: "these
issues should not come [back] ... this should be in your code to check all
these issues properly." Ten checks, each one existing because that exact
bug actually happened; all three sync scripts call `verifySync()` at the
end and exit non-zero on failure. It checks the aggregate, never a single
example — the Laravel↔Lark bridging bug survived an earlier "verified with
a real client" claim precisely because one working example proves nothing.
It caught two real problems within minutes of being written, and a third
(below) that had been silently recreating a row on every single run.

**Idempotency was broken in three separate places, all found by running
each sync twice and diffing — now proven and guarded:**
- The JS normalizer and the SQL generated column disagreed on Laravel's
  malformed `project_url` values (the JS used `new URL()`, which strips
  embedded newlines and concatenates, where SQL cuts at the first one). A
  supposedly no-op re-run created 6 clients and 16 websites.
  `apps/web/scripts/canonical-domain.mjs` is now the single JS twin of the
  SQL function, and `scripts/check-domain-parity.mjs` proves they agree on
  every real row (3,599/3,599). **Change one, change the other, run that.**
- Postgres `btrim()` trims spaces but NOT newlines, so two rows whose
  `primary_url` began with a newline normalized to NULL in SQL and to a
  real domain in JS. Fixed in 0012 with an explicit `^[[:space:]]+` strip.
- The Lark sync derived its lookup key from one field and stored
  `primary_url` from a different one, so when "Domain Linked" held free
  text (real value: "Will not renew anymore") the created website's
  generated domain was NULL while the key was not — invisible to the next
  run, recreated every run, forever. Fixed by storing the field the key
  actually came from. Now covered by verify check 10.
- Both syncs had a latent compounding bug: an ambiguous client-name match
  was flagged for review and then **fell through and created a new client
  anyway** under the same contested name — making the name more ambiguous
  next run, so it created another, every run. Contradicted both scripts'
  own documented contract. Fixed with an `ambiguousName` guard in each.
- Review JSON files were written relative to `process.cwd()`, so running a
  sync from the repo root produced an untracked copy outside the
  `.gitignore` rule that only covered `apps/web/`. Now script-relative.

Both syncs verified genuinely idempotent afterwards: run A then run B, with
B creating 0 clients, 0 websites, 0 contacts.

**Lark multi-domain families — Rupash's Ucommune example, encoded 2026-08-15:**
He explained the semantics explicitly, with a screenshot. **One family = one
client, but a family can hold SEVERAL DIFFERENT domains**, and which field
the domain lives in depends on the line type:

```
Ucommune                            <- parent: the company
  Domain : www.uclub.asia           <- domain line; domain is in the DESCRIPTION,
      Domain Linked = "Will not renew anymore"   while Domain Linked holds a NOTE
  Business 40                       <- hosting line; domain IS in Domain Linked
      Domain Linked = www.ucommune.com.sg
```

Reading: client Ucommune holds `uclub.asia` with **no hosting on it**, and
separately has hosting whose domain is `ucommune.com.sg`. Verified against
the real records — all three rows resolve to one client, each service_line
links to its own domain's website, and both domains exist as websites under
that client, so either one finds Ucommune in search. The rules
(domain-in-either-field, client-per-family but website-per-record, every
family domain becomes its own website) are written into `sync-lark.mjs` as a
header block and into `docs/DATA_SOURCES.md`. `canonical_domain()` returning
NULL for free text is what stops "Will not renew anymore" being treated as a
domain — that exact value used to create a junk website on every run.

**Client merging — 63 done, 38 held (2026-08-15, Rupash approved "if the
company names matches and you know that this is really the same company then
merge.. if any doubt then let me know").**
`apps/web/scripts/merge-duplicate-clients.mjs`. Design points that matter:
- **Joins ONLY on a shared canonical domain, never on a name.** Name
  matching is what produced the fictional "Ace" client from three unrelated
  businesses. A domain belongs to one company; that is the whole evidence
  base.
- **Connected components before merging.** Merging pair-by-pair chains
  transitively (A-B, B-C, C-D fuses four companies), so pairs are grouped
  into components and anything larger than a clean pair is held back.
- **Held back:** components of 3+, components spanning several distinct Lark
  company names, and org-vs-org pairs with no shared contact email domain
  and no shared word — a shared domain between two *companies* can mean a
  vendor/parent relationship rather than identity ("Dr. Mortgage" vs
  "OneStop Professional Consultancy"). Person-vs-company is unambiguous and
  merges.
- **Survivor = the more company-like name**, dominated by whether the name
  appears in the shared domain (this is what stops "Steven and Brain"
  beating "Spillstation Asia" on a naive word-count heuristic).
- **Second signal recorded for audit**: 55 of 63 also share a contact email
  domain (`aileen.ong@halcyonagri.com` under both sides of the Halcyon
  pair). Written to `merge-clients-report.json`.
Result: cross-client mismatches 203 → 99, Laravel↔Lark same-domain merge
rate 95.8% → 98.3%, clients 3,057 → 2,995.

**MERGING IS NOT DURABLE WITHOUT AN ALIAS TABLE — learned the hard way.**
Laravel's `maintenances` rows still carry the old `client_name` text, so the
first sync after the merge recreated a client that had just been merged away
("Agnes", whose row's project_url doesn't resolve to any website, so it fell
to name matching, found nothing, and created her again). Every merge would
undo itself on every run. Migration 0014 `client_aliases` records the
discarded name against the survivor; both syncs consult it in their
name-fallback step *before* the similarity match, because a recorded alias
is a verified human decision. Verified after: both syncs re-run create 0
clients / 0 websites / 0 contacts. Searching the old name still works —
the discarded name survives as a contact too (tested live: "Lee Min Jia"
returns Yamato Transport with both systems' data merged).

**Search coverage is now an eval, not a claim — 16/16 passing** —
`apps/web/evals/search-combinations.mjs`, 16 cases against the DEPLOYED API
(not a local reimplementation of the query, which would pass even if the
live tool were broken): all eight www/http/https/trailing-slash
permutations, the sibling domain in the same Lark family, company full and
short name, contact person's name, client email, a colleague on the same
`@company-domain`, and project name.

**Regression testing against the sources (2026-08-15 evening) — what it
found, and why it exists.** Rupash asked for a real comparison rather than
more assurances: "check in the laravel database and see some results, now
check if you get same result in your supabase". `reconcile-laravel.mjs` and
`reconcile-lark.mjs` do exactly that, re-deriving every expected value from
the raw source row. Three defects surfaced immediately, none of which any
amount of reading the sync code had caught:

- **Every date was a day early** — 4,464 start_dates, 4,450 end_dates.
  `new Date(mysqlValue).toISOString()` reinterprets a plain calendar date as
  a local-midnight instant, and Singapore is UTC+8. Every expiry date in the
  system was wrong. Fixed with `dateStrings: true` and a `laravelDate()`
  helper that never touches a Date object.
- **`project_manager` was never synced** (4,514/4,537 populated) —
  migration 0017.
- **13 Lark fields were dropped**, including the whole renewal-reminder
  trail and `Owner`. Now captured in `service_lines.details`, built by
  EXCLUSION so a new Lark column lands automatically rather than silently
  disappearing.

**Two more date/column defects, found by RENDERING the morning digest against
real data rather than by reading code (2026-08-15 night):**

- **`current_date` is the session's date, and Supabase's session is UTC.**
  `pohmeng.com` expired 2026-08-14 and `v_service_expiry` reported
  `days_until_expiry = 0` on 2026-08-15 SGT. For the eight hours between
  Singapore midnight and 08:00 SGT every days-until number was one too high
  and every "expires today" meant "expired yesterday". Same class as the
  Laravel one-day error (rule S1) but **invisible to both reconcilers**,
  because the stored dates were always correct — only the arithmetic against
  "now" was wrong. Migration 0025 pins both views to
  `(now() at time zone 'Asia/Singapore')::date`.
- **`total_man_hours` is not the total.** The digest rendered "5/0h left".
  The sync is faithful (Laravel row 4087 matches exactly); the view read the
  wrong column. `man_hours` is the contracted allowance — 3,220 of 4,544
  rows populated, against `total_man_hours` at 75.

  **BUT `used + bal = man_hours` IS AN EMPTINESS DETECTOR, NOT AN INTEGRITY
  CHECK, and reading it as drift is what sent 16.0.8 hunting a sync fault in
  data that is simply absent (corrected 2026-08-24).** It reconciles on 2,063;
  of the 1,157 that do not, **1,154 (99.7%) are `used = 0 AND bal = 0`** and
  genuine drift is **3 rows** — 0.3% of the gap, 0.09% of all contracted rows,
  and worth quoting with the denominator attached because those two numbers
  look like a disagreement and are the same fact. So *"2,063 of 3,220
  reconcile"* means *"1,154 records hold no hours data at all"*. The three real
  drift rows are nameable rather than a class: Fixwerks, Ledgen, Love for
  Craft. This line previously said the ~36% were *"Laravel's own drift — the
  four columns are independently editable running totals"*, which is true of
  three rows and false of 1,154.

  Downstream: a zero balance on those 1,154 plans means nothing was ever
  logged, NOT that the allowance is spent — see `lib/brain/hours-tracking.ts`,
  whose caveat used to assert the opposite. Migration
  0026 exposes it as `contracted_man_hours` and stops surfacing
  `total_man_hours` at all; `client360.ts` now returns hours_contracted /
  hours_used / hours_remaining together.

Confirmed as NOT bugs, having checked rather than assumed: `date_of_expiry`
really is a tinyint flag despite the name; `clinet_email_toggle` and
`custom_expiry` only ever hold 0/1/null so the boolean cast loses nothing;
and the two price "mismatches" are Postgres correctly rounding 336.0012023
(a price with a date typed into it) to cents.

**The Lark base being synced was a STALE COPY — switched 2026-08-15.**
The old base (`PObYbXjrPao8Pmsg2w1ldp8UgSe`) shares all 6,211 record ids and
the identical 29-field schema with production
(`ONS5b3T0RaFxcjsdq5buaQP1smd` / `tblXOwOgQnqtrMxs`), which is why it looked
like one Base viewed two ways — a conclusion stated too confidently at
first, on ids and schema alone. A full record-by-record value comparison
showed the copy missing renewals already processed: two hosting lines still
at 2026 expiry where production says 2027, and a "Renewed" note the copy had
as "No Reply". **Identical ids and identical schema are not evidence of
identical data.**

The production token does not evaluate Lark's two `formula` fields, so
`Status` and `Yrs Purchased` are now derived in `sync-lark.mjs`, with the
rules reverse-engineered from the ~4,000 values the old base had computed
and verified against them: Status is Expired when Date of Expiry <= today
(boundary confirmed exact), Yrs Purchased is whole years between start and
expiry. `reconcile-lark.mjs` asserts the derivation RULE for such fields
rather than skipping them, so a token that quietly stops returning a field
can't still look like a clean reconcile.

**The Lark sync was upsert-only, so it could not see a deletion — fixed
2026-08-18 (migration 0067, rule S7).** `sync-lark.mjs` wrote every record
it fetched and did nothing about the rest, so a record deleted in the Base
kept its expiry date, status and renew_note in `service_lines` forever and
stayed indistinguishable from a live line. All 15 integrity checks passed
throughout, because none of them compared the row count to anything.

Found by the run counts in `audit_logs.metadata`: nineteen consecutive runs
from 2026-08-14 to 2026-08-17 01:33 each wrote exactly 6,211 service lines,
and both runs on 2026-08-18 wrote exactly 5,211. A cliff, not drift.

**Four explanations fit that shape and only one of them was true**, so each
was ruled out rather than argued away:

| Candidate | How it was excluded |
|---|---|
| Pagination stopping early | `+record-list --offset 5211` returns 0 rows, `has_more: false` |
| Records moved to another table | `+table-list` shows the Base holds ONE table, `records_count: 5211` |
| Hidden from the bot's view | `+record-get` says "Record not found" under the bot identity **and** under Rupash's own user identity |
| Deleted at source | What is left, and consistent with everything else |

And it was housekeeping, not an accident: of the 1,000, zero are Active
(665 Expired, 335 with no status), zero carry an expiry later than 2024, and
596 have a parent that also went — whole dead client families removed
together. Nothing currently due for renewal was affected, which is luck about
this particular purge, not a property of the old code.

What the fix does, and the two parts worth keeping in mind:

- **Absence is confirmed, not inferred.** A record missing from a paginated
  fetch might have been deleted, or its page came back short, or the table
  changed under the offsets, or a permission narrowed. Each candidate now
  gets a direct `+record-get` (batched 100, reading `record_not_found` off
  the manifest, **not** the ndjson — a missing record still gets a row there
  with every field null) before anything is written. A false tombstone hides
  a live renewal, which is this same bug pointed the other way.
- **The filter lives in `v_service_expiry`, not in each caller.** That view
  is read by MIRA's `expiring_services` tool *and* by the 08:00 n8n digest
  over PostgREST, so filtering it once is what stops the two answering the
  same question differently — the 0062 lesson, which was that the read paths
  are the dangerous half of a soft delete, not the column.

Nothing is deleted: 6,214 rows before, 6,214 after, 1,000 carrying
`source_deleted_at`. `v_service_expiry` went 3,957 → 3,292 dated lines.
Two integrity checks now police both directions (a stale row left unmarked,
and a revived row left marked), taking the suite from 15 to 17.

Two things this turned up that are worth knowing before touching that script:
**the bot has `base:record:read` and nothing else** — `base:table:read` is
still unapplied, so `+table-list` and its authoritative `records_count`
are not available to the scheduled sync, which is why confirmation is
per-record. And **`synced_at` used to be `new Date()` evaluated per row**,
spreading one run across 372 distinct timestamps; it is now one value per
run, which is what makes "did the last full sync touch this row?" an exact
question instead of a date-eyeballing exercise.

**Lark real-time push is built but not wired up.**
`/api/integrations/lark/base-webhook` accepts Lark Base Automation's "Send
HTTP request", tested against production (auth rejects, partial payload
updates only what it sent, timezone verified, test record restored). Rupash
could not find Automations in the Lark UI — possibly a plan limitation. Not
a blocker; scheduled sync covers the same ground. Setup steps in
`docs/LARK_BASE_AUTOMATION_SETUP.md`; the shared secret is deliberately not
in the repo.

**Dify + n8n: everything that does not need a server is done (2026-08-15
night).**
- **`POST /api/knowledge/retrieval`** implements Dify's External Knowledge
  API against Supabase, so Verz's SOPs are never copied into Dify. Live in
  production and verified there (wrong key → 1002/403; real query → records).
  9 contract cases pass locally: 1001 on a malformed header, 1002 on a bad
  key, 2001 on an unknown knowledge id, 400 on empty query and non-JSON,
  threshold applied server-side, top_k clamped.
- Ranking is REAL, not faked. The contract requires a 0–1 score and filters
  on it; returning a flat 1.0 would make `score_threshold` silently inert
  while looking correct. Migrations 0022–0024 add a generated tsvector, a GIN
  index and `search_knowledge()`. **The reasoner's `knowledge_search` calls
  the same function** — two callers ranking one corpus differently is how a
  question starts getting two answers depending on which door it came in.
- Scores are LEXICAL and run low (0.78 / 0.62 / 0.29 / 0.07 are all correct
  hits on the same document). **Dify's score_threshold must be 0**; its
  default of 0.5 discards half of those. Written into `docs/DIFY_SETUP.md`.
- **The three n8n workflows were rewritten** (`automation/n8n/`). All three
  originals were broken: 01 queried `domains`/`ssl_certificates`/
  `hosting_plans`, deleted in 0005; 02 read a `clientId` the caller never
  sent and called Dify directly; 03 POSTed to an endpoint deleted in 0010.
  All three read `LARK_TENANT_ACCESS_TOKEN` as a static env var — those
  expire in ~2 hours. Every query and every Code node in the replacements was
  run against live data before committing.
- **`infra/vps/`** holds the whole stack: Caddy (automatic TLS), n8n on
  Postgres, and `brain-sync` as a one-shot image the host's cron invokes.
  `bootstrap.sh` installs and configures but deliberately does not start.

**Not built:**
- **No server exists**, so none of the above is running. Rupash must create
  it; see `infra/vps/README.md`. The under-appreciated reason it matters:
  the Laravel MySQL host whitelists IPs, so a stable IP is the only way that
  sync ever runs unattended.
- ~~The Lark sync cannot be scheduled anywhere~~ **RESOLVED 2026-08-15.** It
  now passes `--as bot`, using MIRA's app credentials instead of a keychain
  token. Needed `base:record:read` granted AND MIRA added as a collaborator
  on the Base — Lark gates the document separately from the API scope, and
  the error walked 99991672 → 91403 → ok as each was fixed. Bot-identity dry
  run: 6,211 service_lines, 0 new clients, 0 new websites, identical to user
  identity. Historical note on how it was diagnosed:
  this is NOT a rewrite.** lark-cli takes `--as bot`, and probing it against
  the production base returned `{"identity":"bot","code":99991672,
  "missing_scopes":["base:record:read"]}` — the request reached Lark's API
  and was rejected purely on SCOPE, so `--as bot` already mints a tenant
  token from the stored app secret with no user session. Fix: apply
  `base:record:read` (that exact scope, not the `base:record:retrieve` /
  `base:table:read` pair the docs used to name), release a version, add
  `--as bot`. Possibly also add the app as a collaborator on the Base
  document, which Lark gates separately — unverified, the scope check fails
  first. The cron entry exists, commented out, with the reason inline.
- **`knowledge_documents` holds ONE fixture document.** The retrieval
  endpoint, the ranking and the Dify wiring are finished and will answer
  almost nothing until real SOPs are ingested. That is the largest remaining
  gap and it is a content gap, not a code gap.
- `type_of_projects` is now RESOLVED (migration 0013, `project_types`) —
  see below. `type_of_hosting` is still open and the client-dedup decision
  is still Rupash's to make (see the discovery/schema section above).

**`type_of_projects` resolved from data, not from PHP (2026-08-15):**
Rupash pointed out the full mysqldump was already in the project folder, so
every DB avenue got exhausted properly: all 31 tables enumerated — the only
lookup tables are `maintenance_types`, `services`, `category`, `stages`,
`modules`, and none carries these values (`services` is
WordPress/Magento/Custom/Mobile App/Copywriting/… at ids 1,2,3,9,11,16,19-24,
a different list used for documents, ids don't line up). No Telescope data
in the dump either.

What DID resolve it was correlating against a signal that has nothing to do
with `type_of_projects`: **`maintenance_types` titles name the platform**
("Shopify Maintenance (Turquoise)", "WP Maintenance (Basic)"). Joining them:
WordPress-named plans land on `project_type_raw = 1` (710/718, 98.9%) and
Shopify-named plans on `3` (170/171, 99.4%) — exactly the dropdown's
positions 1 and 3, over 880 records. Combined with the range being exactly
1–7 contiguous over 3,329 rows against a 7-item dropdown, that's enough.
Migration 0013 records a per-row `confidence` column ('corroborated' for 1
and 3, 'inferred' for the rest) so nobody later mistakes display-order
inference for source-verified fact. **No FK on purpose** — the lookup can't
be synced from Laravel, so an FK would break the sync if Laravel added an
eighth type; `sync-verify.mjs` check 12 catches unmapped values instead.
`client360.ts` now returns a readable `project_type` alongside the raw int.

**`type_of_hosting` is NOT resolvable this way and needs the labels.** The
equivalent correlation fails: hosting names do appear in `remarks`/
`maintenance_history` (108 rows mention Business 40 / ISV20 / GCE), but they
are narrative ("migrated from Business 40 to…"), so "Business 40" maps to
ints 10, 1 AND 4 and "ISV20" to 4, 3, 2 AND 12 — describing history, not the
row's own type. `hosting_type_raw` is 1–15 with 13 distinct values in use (9
and 14 never used). Needs the "Type of Hosting Plan" option list as text, or
better, the `value=` attributes from the dropdown's HTML.
- No AI actions (Phase 8) — unchanged from before.

**Environment gotchas hit and fixed this round (2026-08-14 evening) — worth knowing before touching this app again:**
- **A Route Handler returning stale Supabase data is not a PostgREST
  schema-cache problem — check Next.js's fetch cache first.** Spent real
  time chasing this the wrong way: `GET /api/brain/client/:id` kept
  returning a pre-migration-0006 row (old `status` value, old `plan_type`)
  long after the database was verifiably correct (checked with a direct SQL
  query, bypassing the API entirely). Ruled out, in order: a stale
  PostgREST schema cache (sent `NOTIFY pgrst, 'reload schema'` — no change),
  Vercel's CDN (checked response headers — `X-Vercel-Cache: MISS`, so the
  CDN was never the layer caching it). Actual cause: Next.js App Router
  caches `fetch()` calls by default, `supabase-js` calls `fetch()`
  internally, and nothing in this app had opted out. Fix required **two**
  changes, not one — `export const dynamic = "force-dynamic"` on every
  `app/api/**/route.ts` file was necessary but **not sufficient on its own**
  (confirmed: redeployed with just that change, still stale); the fix that
  actually worked was passing an explicit `global: { fetch: (url, init) =>
  fetch(url, { ...init, cache: "no-store" }) }` into `createClient()` in
  `apps/web/lib/supabase.ts`, pinning every PostgREST call this client makes
  to no-store regardless of route-level config. If a future data-freshness
  bug shows up anywhere else in this app, check this pattern is present
  before assuming it's a database or RLS issue.
- **Vercel "Sensitive" environment variables are not available to Edge
  Middleware** — only to serverless functions. `BRAIN_SERVICE_TOKEN` and
  `BRAIN_ALLOWED_EMAIL_DOMAINS` were added via `vercel env add` (which
  defaults to Sensitive) and silently never reached `middleware.ts` — the
  service-token bypass returned 401 for the *correct* token until both vars
  were removed and re-added with `--no-sensitive`. If a future env var needs
  to be read inside `middleware.ts` specifically, add it with
  `vercel env add NAME production --no-sensitive`, not the default.
- **`vercel deploy --prod` must run from the repo root, not from
  `apps/web`.** Project Root Directory is correctly set to `apps/web` (for
  GitHub-triggered builds, which clone the full repo). Running the CLI
  deploy from inside `apps/web` double-applies that root directory and fails
  with `The specified Root Directory "apps/web" does not exist` — the CLI
  needs to see the full repo so it can apply Root Directory itself.
- `lib/auth.ts`'s constant-time secret comparison is built on Web Crypto
  (`crypto.subtle.digest`), not Node's `crypto.timingSafeEqual` — deliberate,
  not a style choice. `middleware.ts` imports it and middleware always runs
  on the Edge Runtime, which has no Node `crypto` module; Web Crypto is a
  global in both Edge and Node 19+, so one implementation covers both the
  middleware and the two Node-runtime webhook routes that also use it.

**More gotchas, hit while building the Laravel and Lark sync scripts
(2026-08-14/15 night):**
- **`supabase-js`'s plain `.select()` caps at 1000 rows** (PostgREST
  default) — no error, no warning, just silently wrong past row 1000. Any
  "read what already exists so I don't duplicate it" query needs explicit
  `.range(from, to)` pagination (see `fetchAll()` in both sync scripts) —
  never assume a plain `.select()` returns everything. Cost real duplicated
  data in the Laravel sync's second run (961 clients) before this was
  caught; cleaned up and fixed before the Lark sync was written, so that
  one used `fetchAll()` from the start.
- **A table with no unique constraint to upsert against isn't idempotent
  just because the script "looks" idempotent.** `contacts` doubled on a
  second Laravel-sync run — unlike `maintenance_plans`/`service_lines`
  (real unique keys: `laravel_maintenance_id`, `lark_record_id`), there was
  nothing to upsert against. Fix: read existing `(client_id, email)` pairs
  first, skip ones already present.
- **`execFileSync("npx", args)` needs `shell: true` to find `npx` on
  Windows** (plain `spawnSync` doesn't resolve `.cmd` shims the way a shell
  does) — but that then exposed a second issue: cmd.exe's shell-quoting did
  not correctly escape an absolute path containing a space (this repo lives
  under "...AI Transformation...", which broke a `--output <path>`
  argument by splitting it into two). Fixed by using a relative path
  instead of fighting the quoting.
- **When matching an existing row by a foreign lookup, double-check which
  field is the id you actually want.** Caught in code review, not after a
  bad write: resolving a client via an existing website match used
  `existing.id ?? existing.tempId ?? existing.client_id ?? ...` — `.id` on
  a real website row is the *website's own* id, not its owning client's,
  so this would have assigned `client_id = a websites.id` (an FK violation
  at best). The correct chain only ever checks `.client_id`/`.tempClientId`.
- **Don't assume a documented hierarchy depth without checking the full
  dataset.** `docs/DATA_SOURCES.md`'s Lark example is 2 levels (company →
  domain/hosting), and a first version of the sync sorted records on a
  simple has-parent/no-parent split on that assumption. The real base
  (6,211 records, not the small screenshot sample) turned out to have at
  least one genuine 3-level chain — a grandchild could sort before the
  parent-child it depends on. Fixed by computing each record's actual
  chain depth and sorting on that, not a boolean.

**Open questions, not blocking, don't guess at them:**
- The Laravel reminder system's **structure** is now understood (confirmed
  2026-08-14 against the full schema, all 33 tables —
  `docs/DATA_SOURCES.md` "Full schema confirmed"): `maintenance_email_templates`
  is the rule engine (type × expiry stage → subject/content/recipients/cadence),
  `maientance_email_trigger` is the per-send execution log, and it's genuinely
  more than an alert — `pdf_name` + `client_signature` +
  `accepted`/`rejected` describe a renewal quote/PDF + e-signature acceptance
  flow. **Still open:** what actually fires it (Laravel's cron schedule isn't
  visible from the database, only from PHP source) and the same question for
  the Lark base's `1 Month Before`/`R1 Done`/etc. fields (Lark Automation,
  external script, or manual — not yet checked). Understand both trigger
  mechanisms before Phase 9 adds a third that might disagree with either.
- `type_of_hosting`/`type_of_projects` integer mapping — confirmed
  unmappable from the database (see above). Same problem now confirmed for
  two more columns: `maintenance_email_templates.expiry_type` and `.email_type`.
  All four need the Laravel PHP source, not a guess.
- Client dedup policy when `websites.primary_url` matching still finds
  near-duplicates.

**Sync pipeline, as it actually stands:** local commits push to GitHub
automatically. GitHub→Vercel auto-deploy is live and confirmed (see above) —
a push to `main` deploys to production without a manual `vercel deploy`
step, though the CLI remains available for out-of-band deploys (e.g. to pick
up a just-added env var without waiting on a new commit — must be run from
the repo root, see "Environment gotchas"). GitHub→Supabase is deliberately
manual always — migrations are applied by hand (`supabase db push`) and the
result is checked against the live database directly, not assumed from the
migration file's intent.

## Build order (don't parallelize phases)

Follow `docs/PROGRAMME_PLAN.md` Section 6/11: stand up real infra first
(Supabase project + apply migrations, Dify, n8n), get Laravel/Freshdesk
syncing read-only, verify the 9 Maintenance Brain v1 questions
(`docs/PROGRAMME_PLAN.md` Section 7) work reliably end to end — only then
move to Lark/Freshdesk automation (Phase 4–5). Building AI actions (Phase
8) before v1's basic Q&A is solid is the most likely way to waste effort.

## Conventions established so far

- Every AI-initiated write should call `writeAuditLog()` from
  `apps/web/lib/audit.ts` — see that file's header comment.
- Server-side Supabase access always goes through `supabaseService()` in
  `apps/web/lib/supabase.ts` (service role, bypasses RLS) — never expose
  the service role key to the browser.
- External system ids are the join keys back to source systems — match on
  those, never on names. The real ones are
  `maintenance_plans.laravel_maintenance_id`, `service_lines.lark_record_id`
  and `tickets.freshdesk_ticket_id`. **`laravel_client_id` and
  `laravel_project_id` no longer exist** (dropped in migration 0010):
  Laravel has no clients table and no project id column, so both were 0%
  populated while this very list called them the join keys — which is
  precisely how two code paths came to depend on something that could never
  match.
- Risk-tiered actions (`docs/PERMISSIONS.md`): low/medium/high, with
  medium+high always requiring human approval regardless of AI confidence.

## Reference docs in this repo

- `docs/SYNC_RUNBOOK.md` — **start here for anything sync-related**: what to
  run, in what order, the merge checkpoints and sync rules, and the
  non-negotiables (history never collapsed, never write back to a source)

- `infra/vps/README.md` — the server: what runs there, why each piece cannot
  be serverless, and the two things that must be true before first start
- `docs/DIFY_SETUP.md` — wiring Dify to the Brain's own retrieval endpoint,
  and the score_threshold that must be 0
- `docs/ARCHITECTURE.md` — **mostly SUPERSEDED 2026-08-21.** One commit, day
  one, never updated, and it named Dify as the reasoner and n8n as the
  automation layer — both now wrong. Only "the one rule that matters most"
  survives, and it is quoted above. **For the current picture read
  `docs/ARCHITECTURE_DECISION.md` §4.0 or `/admin/architecture`**
- `docs/ARCHITECTURE_DECISION.md` — the current architecture: the system map
  (§4.0), two lanes, the reasoner, replacement cost per layer, the learning
  loop. Served as a designed page at `/admin/architecture`
- `docs/ARCHITECTURE_REVIEW.md` — the 2026-08-19 platform review (Agent /
  Channel / Reasoner / Model separation), 81 findings, deliverables A–K.
  Roadmap §15 is this review turned into 25 trackable steps
- `docs/VERSIONS.md` — **read before any "roll back" request.** Which tag,
  which commit, which database snapshot, and the actual restore commands —
  do not guess or re-derive this from git log
- `docs/DATA_MODEL.md` — table-by-table schema reference, as built
- `docs/DATA_MODEL_V2.md` — **read before writing any migration for §16.** The
  schema the new architecture implies: ~10 new tables, ~7 altered, and the four
  concepts that must be decided once rather than thirteen times. Also carries
  the numbering rules for a batch this size — 0085 is the latest, and two
  `0059`s once nearly shipped a privilege revocation that would never have run
- `docs/PERMISSIONS.md` — risk tiers and audit contract
- `docs/PROGRAMME_PLAN.md` — the full narrative roadmap and cost strategy
- `README.md` — local dev setup steps

<!-- GitHub App access to this repo confirmed by Rupash 2026-08-14T07:56:59Z -->

<!-- Commit author corrected to a GitHub-verified address, retrying auto-deploy check -->
