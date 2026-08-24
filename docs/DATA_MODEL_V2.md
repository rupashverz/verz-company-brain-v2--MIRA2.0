# Data model for the v2 architecture — design before migration

**Written 2026-08-21**, on Rupash's question: *"there seems a lot of database
structure changes and it's major as we changed a lot, so don't you think you
need to plan the database structure first?"*

**Yes.** Here is the number that settles it: **the word "department" appears in
13 separate §16 items.** Thirteen items each inventing their own notion of a
department produces thirteen incompatible shapes, and this repo already carries
the scar from that exact class of failure — `laravel_client_id` was named as
"the join key back to Laravel" in two documents while being 0% populated and
structurally impossible to fill, and two code paths came to depend on it.

**Scale of the change, §15 and §16 together:** 47 tables and 85 migrations
today. The work implies **11 new tables, ~17 altered, and 6 columns dropped** —
across 27 items. §15 alone carries a new table, ten columns, two drops, a
uniqueness constraint and a SQL function, none of which was in this document's
first pass.

---

## What this document is, and what it is NOT

**It IS** one place where the *shared* concepts are decided — what a department
is, what a scope is, how user, agent and channel relate, what an episode is —
so that twenty-seven items across §15 and §16 implement **one** model.

**It is NOT permission to build tables ahead of their readers.** §13's
discipline stands unchanged: *a capability column ships in the same commit as
the code that refuses a request because of it.* A design says how the pieces
fit; each migration still lands with the code that reads it.

Those two are not in tension. The failure this prevents is *incoherence*, not
*sequencing*.

---

## 1. The four concepts to decide once

### 1.1 Department

Lands in at least six places: the agent registry, data ownership, the source
registry, user access, scoped retrieval, and the channel router.

**Decision: a table with a key, not a text enum.**

```sql
create table departments (
  key         text primary key,          -- 'maintenance' | 'sales' | 'web' | 'marketing'
  name        text not null,
  status      text not null default 'active'
                check (status in ('active','paused','retired')),
  created_at  timestamptz not null default now()
);
```

**Why a table.** Agents, sources, users and rows all reference it. A text
column takes `'Maintenance'`, `'maintenance'` and `'maintenence'` without
complaint, and the third one **fails open** — a row nobody can match belongs to
nobody, and "belongs to nobody" must never mean "visible to everybody". Same
reasoning as `client_aliases` and `maintenance_types`: a lookup with an FK
cannot drift.

### 1.2 Scope — who may see a row

**Decision: an explicit visibility column that defaults to PRIVATE**, plus the
owning department, with a constraint tying them together.

```sql
-- applied to every table that can hold department-owned data
alter table knowledge_documents
  add column visibility text not null default 'department'
      check (visibility in ('shared','department')),
  add column owner_department_key text references departments(key),
  add constraint knowledge_scope_coherent check (
    (visibility = 'shared'     and owner_department_key is null) or
    (visibility = 'department' and owner_department_key is not null)
  );
```

**The default is the whole design.** `'department'` with no owner set will
*fail the constraint* rather than quietly becoming visible. A row that forgets
to declare itself cannot be inserted at all — which is the same direction as
`isExternalDomain` being an allowlist, and the opposite of what a nullable
`department` column would do.

**Which tables get it:** `knowledge_documents` first (16.B.9/16.B.10), then any
table an ingest writes on a department's behalf. **Not** `clients`, `websites`,
`contacts`, `service_lines`, `tickets` — those are the *shared* half, and
putting a scope column on them would invite someone to set it.

### 1.3 User, agent, channel — three things, currently two

`assistants` is the agent. `channels` is the door. **They are read as one
object today**, which is why `16.0.5` now carries the correction. Three
relationships, and only the third is enforced:

| Relationship | Table | Today |
|---|---|---|
| user → department | `role_departments` **(new)** | does not exist |
| user → agent | `role_assistants` | **exists, read by nothing on the answering path** |
| agent → tool | `assistant_tools` | **enforced** via `allowedToolNames` |
| agent → source | `assistant_sources` | exists, read by one admin page |
| agent → agent | `agent_edges` **(new)** | does not exist |

```sql
create table role_departments (
  role_key       text not null references roles(key) on delete cascade,
  department_key text not null references departments(key) on delete cascade,
  primary key (role_key, department_key)
);

create table agent_edges (
  caller_key text not null references assistants(key) on delete cascade,
  callee_key text not null references assistants(key) on delete cascade,
  enabled    boolean not null default true,
  primary key (caller_key, callee_key),
  constraint no_self_call check (caller_key <> callee_key)
);
```

**`agent_edges` records what is *permitted*, never what is *sufficient*.** The
call is still evaluated with the **user's** rights, per ADR §4.2 rule 2. An
edge says "these two may talk"; it never says "the caller inherits the callee's
access".

### 1.4 Episode — the unit of work

`tool_calls` records *steps*. Nothing records a *job*.

```sql
create table episodes (
  id              uuid primary key default gen_random_uuid(),
  assistant_key   text references assistants(key),
  channel_key     text references channels(key),
  employee_id     uuid references employees(id),
  asked           text not null,
  outcome         text check (outcome in ('answered','refused','failed','corrected')),
  corrected_by    uuid references employees(id),
  correction      text,
  started_at      timestamptz not null default now(),
  ended_at        timestamptz
);
```

**No FK from `tool_calls` to `episodes`, deliberately** — the same reasoning
that kept `tool_calls` free of an FK to `ai_conversations`: the parent row is
written when the work *completes*, so a job that dies mid-loop would have its
trace rejected, and that is the trace most worth keeping. Correlate on an id
carried in the trace, not on a constraint.

---

## 2. What §15 implies — a new table, ten columns, two drops

**This was missing from the first pass of this document, which covered §16
only.** §15 is the 2026-08-19 platform review turned into steps, and most of
its schema hides inside items whose titles are about behaviour.

| Change | Item | Ships with |
|---|---|---|
| **NEW `access_refusals`** | 15.1.6 | the three refusal returns in the ask route |
| `ai_conversations` **+5**: `assistant_key`, `channel_key`, `tier`, `reasoner_key`, `provider_key` | 15.1.3 | 15.1.4, which populates both insert sites |
| `ai_conversations` **+1**: `source` — stamps eval runs | 15.1.7 | the spend cap that must count them and the adoption figures that must not |
| `ai_conversations` **+1**: `lane` (`static_answer\|cache_hit\|model`, NOT NULL, CHECK) | 16.A.11 | `scripts/lane-split-measure.mjs`, `evals/lane.mjs` — decided at the four points `model_used` is already set, never derived from it |
| `tool_calls` **+2**: `assistant_key`, `employee_id` | 15.1.3 | the per-agent screens in 15.1.5 |
| `assistants` **+1**: `reasoner_key` nullable | 15.4.3 | null means platform default; the global setting stays as the rollback lever |
| `models` **+2**: supports-tool-calling, reasoning style | 15.5.3 | **each with its own reader** — refuse a tools-required route to a model without them; size the classifier cap from the style rather than a hardcoded number for one model |
| `models` **UNIQUE(provider, model_id)** | 15.5.1 | safe today: two rows, no collisions |
| **DROP `ai_conversations.confidence`** | 15.1.3 | zero writers since migration 0003 |
| **DROP `assistants.model_profile`** | 15.0.6 → Phase 5 | the render goes first; the column drops in the same migration that replaces it |
| SQL function so `role_assistants` gates | 15.3.3 | identity resolution calls it. **The table exists and is read by nothing on the answering path** |
| DATA: `assistant_tools` row for `website_360` on `client.read` | 15.1.1 | it is fully built and currently unreachable by anyone |

**`ai_conversations.confidence` is dropped and §16 wants confidence back.**
Resolved in the ADR: the drop still happens, and §16 owns **defining what
confidence means** before anything re-adds it. A number with no definition
invites false precision and a reader will believe it.

---

## 3. What to DELETE — measured, not guessed

Every column in thirteen tables was checked for population, then for whether
any code references it. **A third condition was added on 2026-08-21, after
migration 0086 broke a live roadmap item:** the column must also not be named
by an open item in `docs/ROADMAP.md`. §1.7.1 cited
`requested_by_client_contact_id` as the groundwork for client-facing identity;
it was 0% populated and referenced by no code, passed both tests, and was
dropped — leaving the item citing something that no longer existed. **A column
can be dead in the code and alive in the plan.** The drop itself still stands:
an always-null column is a promise, not groundwork. **Four are the `laravel_client_id` shape exactly:
nothing writes them, nothing reads them, and they have been there since the
table was created.**

| Column | Rows | Code references |
|---|---|---|
| `clients.company_registration` | 0 / 3,485 | **none** |
| `websites.developer_id` | 0 / 3,607 | **none** |
| `websites.designer_id` | 0 / 3,607 | **none** |
| `ai_conversations.requested_by_client_contact_id` | 0 / 473 | **none** |

Plus the two §15 already drops, making **six columns to remove**.

**Empty but NOT deletable, and the distinction matters.** These are 0%
populated and have real readers waiting on them — dropping them would delete a
feature rather than tidy a schema:

- `ai_conversations.rating / rated_by / rated_at / rating_note` — the feedback
  path from migration 0051 works; **0 of 472 people have ever used it**. That
  is the finding that reframed the whole learning loop, not a dead column.
- `service_lines.registrar_expires_at / tls_expires_at / verified_at /
  verification_error` — 16.0.6 fills all four next week.
- `knowledge_documents.deleted_at / deleted_by` — soft delete, referenced in
  7 files, simply never exercised.
- `models.context_tokens / quota_*` — read by the admin console.

**And one that is empty for a good reason.** `tool_calls.error` is 0 of 373 —
and `trace.ts` *does* write it. So no tool has ever errored, which is worth
knowing rather than flagging. The column stays: an erroring tool and an empty
one look identical from the answer, and that is what it exists to separate.

---

## 4. Everything §16 implies

| # | Table | New / alter | Item | Ships with |
|---|---|---|---|---|
| 1 | `departments` | new | 16.B.11 | the resolver that reads it |
| 2 | `role_departments` | new | 16.B.11 | user→department check |
| 3 | `assistants` +4 cols | alter | 16.F.3 | 16.F.9's second agent |
| 4 | `agent_edges` | new | 16.B.13 | the agent→agent path itself |
| 5 | `knowledge_documents` +scope | alter | 16.B.9 | `search_knowledge` scope param |
| 6 | `sources` | new | 16.F.6 | the sync that reads it |
| 7 | `policies` | new | 16.B.8 | the gateway that refuses against it |
| 8 | `ai_conversations` ledger cols | alter | 16.0.2 | the two CI assertions |
| 9 | `channel_identities` | new | 16.D.4 | per-channel `open_id` resolution |
| 10 | `tickets.source_class` | alter | 16.0.7 | the analytics that exclude it |
| 11 | `service_lines` renewal outcome | alter | 16.A.10 | the renewal queue screen |
| 12 | provenance cols | alter | 16.B.5 | citations in the answer |
| 13 | `episodes` | new | 16.E.13 | signal capture |
| 14 | `mistakes` | new | 16.E.14 | the teaching interface |
| 15 | `procedures` | new | 16.E.15 ⏸ | gated — repeated episodes first |
| 16 | `learning_candidates` | new | 16.E.2 ⏸ | gated — 50+ clusters |
| 17 | five stores | new | 16.E.4 ⏸ | gated |

**Ten new, seven altered, three of them gated behind triggers.**

---

## 5. Applied so far

| Migration | What | Status |
|---|---|---|
| **0086** | drop 5 never-populated, never-read columns | **applied 2026-08-21, verified against the live DB** |
| **0087** | `models` unique on `(provider_key, model_id)` — §15.5.1 | **applied, and the constraint proven by a refused insert** |

Row counts unchanged either side: clients 3,485 · websites 3,607 ·
ai_conversations 473 · models 2. Nothing else in the list below has been
written.

**Two things caught in the doing, both by checking rather than assuming.** The
§15 item says "provider plus model id" and the column is `provider_key` — the
migration would have failed on deploy. And the first duplicate-insert test
"passed" because a *different* constraint refused it; a test that passes for
the wrong reason has not run.

---

## 6. Migration numbering — the hazard this repo already hit

Latest is **0085**. This work adds roughly fifteen migrations, and CLAUDE.md
records what happened last time two lines of work numbered at once:
`0059_model_benchmarks.sql` and `0059_audit_logs_append_only.sql` both existed,
the CLI keys on the numeric prefix, and the second **would have been treated as
already applied and silently never run** — the worst available outcome for a
migration whose whole job was to revoke a privilege.

**Rules for this batch:**

- `ls supabase/migrations | tail -1` against the **shared** checkout before
  naming one, and **again immediately before pushing**. Renumbering is cheap.
- One concept per migration. `departments` + `role_departments` may share one;
  `policies` may not ride along with it.
- Every migration that adds a scope or capability column names, in its header,
  **the code that reads it** — and that code is in the same commit.

---

## 7. Order, and what actually blocks what

```
departments + role_departments   ─┬─► 16.B.11 user→department, user→agent
assistants +4 columns            ─┘        │
                                            ▼
                                    16.F.9 the specialised agents
                                            │
knowledge scope + search param   ──────────►│  16.B.9 / 16.B.10
sources registry                 ──────────►│  16.F.6
agent_edges                      ──────────►│  16.B.13
                                            ▼
                                    16.F.5 the second department
```

**`departments` is the first migration**, because five other things reference
it. **Nothing about a second department may be built before the scope columns
exist** — the roadmap already says audience scoping happens *before the next
ingest*, and once two departments' documents are mixed there is no way back.

**Not blocked by any of this:** `16.0.6` (watchlist), `16.0.7` (machine
tickets), `16.0.8` (the hours gap), `16.0.3` (the Reasoner interface). Those
touch no new table and can start immediately.
