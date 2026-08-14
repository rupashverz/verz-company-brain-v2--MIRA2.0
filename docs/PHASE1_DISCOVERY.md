> **⚠️ SUPERSEDED — historical record only.**
> This was the worksheet written BEFORE the real systems were read. Several
> of its assumptions turned out wrong: there is no `laravel_client_id` or
> `laravel_project_id` (dropped in migration 0010 — Laravel has no client or
> project id at all), and client identity resolves on the COMPANY, never on
> a contact name. For what is actually true now see `docs/DATA_SOURCES.md`,
> `docs/SYNC_RUNBOOK.md` and `CLAUDE.md`.

# Phase 1: discovery worksheet

## Why this exists

The schema in `supabase/migrations/` was written from a narrative planning
document, not from Verz's actual systems. It is a good guess. It has not been
checked against a single real row.

Every question below exists because getting it wrong is expensive later. The
schema is cheap to change now, while nothing depends on it, and painful to
change once Lark, Freshdesk and Dify are all reading from it.

Fill this in, hand it back, and it becomes migration
`0005_schema_corrections.sql`.

**The single most important question in this document is A3.** If Laravel does
not hold domain, hosting and SSL expiry dates, then five of the nine
Maintenance Brain v1 questions have no data source, and we need to find one
before writing any more code. Answer that one first.

---

## Part A: Laravel

Laravel stays the system of record. The Brain keeps a synced read copy. For
each table below: does it exist, what is it called, and which columns map?

### A1. Clients

The Brain expects (`0001_core_entities.sql`):

| Brain column | Type | Laravel column? | Notes |
|---|---|---|---|
| `laravel_client_id` | text, unique | | The join key. Must never change for a given client. |
| `name` | text, required | | |
| `company_registration` | text | | UEN? Does Laravel store it? |
| `status` | text | | Brain assumes `active` / `inactive` / `churned`. What are Laravel's actual values? |
| `account_manager_id` | uuid to `employees` | | Does Laravel track an account manager per client? |

- Laravel table name: `______________`
- Primary key column and type: `______________`  (integer autoincrement, UUID, something else?)
- Roughly how many active clients: `______`
- Roughly how many total including archived: `______`

### A2. Websites / projects

The Brain expects one `websites` row per site, linked to a client.

| Brain column | Laravel column? | Notes |
|---|---|---|
| `laravel_project_id` | | Join key, must be stable |
| `name` | | |
| `primary_url` | | |
| `technology` | | WordPress / Laravel / other. Free text or a fixed list? |
| `pm_id`, `developer_id`, `designer_id` | | Does Laravel assign people to projects? |
| `status` | | Brain assumes `live` / `maintenance` / `archived` |

- Laravel table name: `______________`
- **Can one client have several websites in Laravel?** Yes / No
- **Can one website have several domains** (redirects, alternate TLDs)? Yes / No

### A3. Domains, hosting and SSL — the critical one

The Brain models these as three separate tables (`domains`, `hosting_plans`,
`ssl_certificates`) with `expires_at` dates on each. Five of the nine v1
questions depend on this data existing somewhere queryable.

**Where does each of these actually live today?** Tick one per row.

| Data | In Laravel | In a spreadsheet | Only at the registrar / host | Nowhere, we look it up each time |
|---|---|---|---|---|
| Domain name and registrar | ☐ | ☐ | ☐ | ☐ |
| Domain expiry date | ☐ | ☐ | ☐ | ☐ |
| Hosting provider and plan | ☐ | ☐ | ☐ | ☐ |
| Hosting expiry / renewal date | ☐ | ☐ | ☐ | ☐ |
| SSL issuer and expiry | ☐ | ☐ | ☐ | ☐ |
| Cloudflare zone / settings | ☐ | ☐ | ☐ | ☐ |

If any row is not "In Laravel", say where it is and who maintains it:

```
(free text)
```

> If expiry data is not in Laravel, do not assume we are blocked. Domain and
> SSL expiry can both be read live (WHOIS/RDAP for domains, the TLS handshake
> for certificates), which is arguably more trustworthy than a synced copy
> that silently goes stale. Hosting renewal usually cannot be, and probably
> needs a source of truth created. Flag it here and we will design for it
> rather than pretend the column is populated.

### A4. Maintenance plans and service credits — ANSWERED 2026-08-14

Confirmed against `INFORMATION_SCHEMA.COLUMNS`. No credit system exists —
man-hours are four running totals directly on the maintenance record
(`man_hours`, `total_man_hours`, `used_man_hours`, `bal_man_hours`), not a
period-based ledger. `service_credits` is removed from the schema rather than
carried as a fiction; the real shape is `maintenance_plans` in
`supabase/migrations/0001_core_entities.sql`, documented column-by-column in
`docs/DATA_SOURCES.md` "Laravel: confirmed schema".

One thing still open from this section: `type_of_hosting`/`type_of_projects`
are plain integers with no lookup table anywhere in the Laravel schema — the
mapping lives in PHP code, not the database. Still need either the Laravel
enum/config source, or `SELECT DISTINCT type_of_hosting, type_of_projects FROM
maintenances;` cross-referenced against the UI's dropdown option lists.

### A5. Sync mechanics

- Can we add a scheduled job to Laravel (Laravel scheduler)? Yes / No
- Who owns the Laravel codebase and can merge a controller? `______________`
- Is there a staging Laravel we can point at first? Yes / No

---

## Part B: Freshdesk

- Freshdesk domain: `________________.freshdesk.com`
- Roughly how many tickets per month: `______`
- Roughly how many tickets in total history: `______`
- Who has Freshdesk admin (needed to create a custom field and an automation
  rule): `______________`

**Company mapping.** The Brain matches tickets to clients via a custom field
`cf_verz_client_id` holding the Laravel client id.

- Are Freshdesk **Companies** set up and populated? Yes / No / Partly
- If yes, is there anything on the Company record that maps to Laravel?
  `______________`
- Are tickets currently associated to Companies reliably? Yes / No

**Ticket shape.** The Brain stores `status`, `priority`, `category`,
`requester_email`, `assigned_agent_id`.

- What status values does Verz actually use? `______________`
- What priority values? `______________`
- Do you already categorise tickets, or is `category` for the AI to fill?
  `______________`

**Recurring issues.** Question 7 of v1 is "what recurring issues does ABC
have". This needs ticket history to be meaningful.

- Is historical ticket data worth importing, or do we start from today
  forward? `______________`

---

## Part C: Lark

- Which product: `open.larksuite.com` (international) or `open.feishu.cn`
  (China)? `______________`
- Who is Lark tenant admin? An internal app needs an explicit publish
  approval, so this person is a hard dependency for Phase 5.
  `______________`
- Is event encryption expected to be on? Yes / No / Don't know
  (changes whether the webhook must decrypt before parsing)
- Which chat or group should proactive alerts post into?
  `______________`
- Can we get a list of employees with their Lark user ids? This populates
  `employees.lark_user_id`, without which the Brain cannot tell who is asking.
  Yes / No

---

## Part D: The business layer

This cannot be inferred from code and is not optional. Without it, Phase 3's
eval suite has no pass criteria, and "is the answer good" stays a matter of
opinion.

### D1. What does a good answer look like?

For each v1 question, what would make you trust the answer? Be specific about
format and about what must never be guessed.

1. Tell me about ABC.
2. Does ABC have active maintenance, and when does it expire?
3. When does abc.com expire, and who is the registrar?
4. When does ABC's hosting expire?
5. When does ABC's SSL expire?
6. What were ABC's last five tickets?
7. What recurring issues does ABC have?
8. How do we handle Cloudflare cache issues?
9. Give me everything I need to know about ABC before contacting them.

```
(free text, or annotate each line above)
```

### D2. What must the AI never do?

Even in later phases. This becomes the risk tiering in `docs/PERMISSIONS.md`.

```
(free text)
```

### D3. Escalation rules

When should the Brain stop and hand to a human, rather than answer?

```
(free text)
```

### D4. Existing knowledge

Phase 4 ingests SOPs and FAQs for retrieval.

- Where do maintenance SOPs live today: Lark Docs, Google Drive, Confluence,
  people's heads? `______________`
- Roughly how many documents: `______`
- Is there a Cloudflare cache SOP specifically? Question 8 of v1 depends on
  one existing. Yes / No

---

## Part E: Access checklist

Needed before Phase 2. Nothing real goes in the repo; all of it lives in
`apps/web/.env.local` or the deployment platform's secret store.

- ☐ Supabase account, and a decision on which region (recommend Singapore for
      latency and data residency)
- ☐ Vercel account
- ☐ Laravel service token, once the sync endpoint exists
- ☐ Freshdesk API key
- ☐ Lark app id, app secret, verification token
- ☐ Anthropic API key
- ☐ Later, Phase 7: Xero OAuth client id and secret

---

## What happens after this comes back

1. Reconcile every answer against the current schema.
2. Write `0005_schema_corrections.sql`: rename what is misnamed, drop what
   Verz does not have, add what the scaffold missed.
3. Update `docs/DATA_MODEL.md` so it describes reality rather than the guess.
4. Only then create the live Supabase project and apply migrations.

Anything answered "don't know" is fine. Mark it and we will find out together,
rather than encoding a guess into the schema and discovering it in Phase 3.
