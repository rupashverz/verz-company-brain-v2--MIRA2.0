# Data sources

## How a Lark family maps to the Brain (read this first)

Confirmed with Rupash 2026-08-15, with his own worked example. This drives
both sync correctness and search accuracy, and it is the thing most likely
to be got wrong by someone reading the Lark base casually.

A **family** is a parent row plus its child rows. The parent carries the
COMPANY name (and usually POC name / email / phone). The children are the
individual things Verz sells them: a domain line, a hosting line, an SSL
line, and so on.

**One family is one client — but it can contain several DIFFERENT domains.**

```
Ucommune                                  <- parent: the company
  Domain : www.uclub.asia                 <- child: domain line
      "Domain Linked" column = "Will not renew anymore"    (free-text NOTE)
  Business 40                             <- child: hosting line
      "Domain Linked" column = www.ucommune.com.sg         (a real domain)
```

The correct reading: the client is **Ucommune**; they hold the domain
`uclub.asia` with us and that domain has **no hosting**; they separately
have hosting with us, and the domain that hosting actually serves is
`ucommune.com.sg`. Two different domains, one client, and neither is "the"
client's domain to the exclusion of the other.

Three rules that follow, all enforced in `apps/web/scripts/sync-lark.mjs`:

1. **The domain can be in either field, depending on the line type.** On a
   domain line it typically sits in the Task Description
   (`Domain : www.uclub.asia`) while the "Domain Linked" column holds
   commentary; on a hosting line it is usually the reverse. The sync tries
   Domain Linked first, then the description. `canonical_domain()` returns
   NULL for free text, which is what stops `Will not renew anymore` from
   being mistaken for a domain — a real value that previously created a
   junk website row on every single sync run.
2. **Client resolution is per family; website linking is per record.**
   Every family member's domain is tried when deciding which client the
   family belongs to, but each `service_lines` row points at the website
   for *its own* domain. A hosting line must not be filed under the domain
   line's website just because they share a parent.
3. **Every distinct domain in the family becomes its own `websites` row
   under that one client**, so searching *either* `uclub.asia` *or*
   `ucommune.com.sg` finds Ucommune.

Known consequence, tracked not hidden: when one family domain already has a
website under a *different* client row, that is near-proof the two client
rows are the same real company (typically Laravel storing a person's name,
"Eileen", where Lark has the company, "Swee Heng Bakery Pte Ltd"). 203
service_lines across 116 client pairs are in this state. They are **not**
auto-merged — client merging is a decision Rupash paused — so
`scripts/sync-verify.mjs` check 11 reports the count and fails if it grows.


Confirmed 2026-08-14 against the live systems. This supersedes the guesses in
`docs/DATA_MODEL.md`, which assumed everything came from Laravel.

## Laravel: confirmed schema (database `seove573369_digitalverz_newdb`)

Read directly from `INFORMATION_SCHEMA.COLUMNS`, not inferred from the UI.
This invalidates a foundational assumption in `supabase/migrations/0001`.

### There is no `clients` table

Client identity is **denormalized onto every `maintenances` row**:
`client_name`, `client_email`, `client_mobile` live there directly. There is
no client id anywhere in this database.

**Consequence:** the Brain cannot receive a pre-resolved client id from
Laravel; it derives its own. How that is done has been corrected twice
against real data, and both corrections matter more than the original note:

- **A client is a COMPANY, not a contact person.** `client_name` is
  frequently a person ("Michelle", "David"); the company is in
  `project_name`. Resolving on the person fused unrelated firms — 425 client
  records had absorbed 1,295 companies between them. The sync now keys on
  the company and refuses to attach a person-name-only row to an existing
  client.
- **Never resolve or merge on a name.** A shared DOMAIN is the only primary
  evidence; see the checkpoints in `apps/web/scripts/merge-rules.mjs`.
  Matching on the name "Ace" once fused three unrelated businesses into one
  fictional client.

`clients.laravel_client_id` and `websites.laravel_project_id` were **dropped
in migration 0010** — they could never be populated, since neither a client
id nor a project id exists in Laravel, yet code had begun to depend on them.
The real join key back to Laravel is
`maintenance_plans.laravel_maintenance_id`, at maintenance-record grain,
because that is the only grain Laravel actually has.

### `maintenances` — the real shape, replacing 0001's `maintenance_plans` guess

`0001`'s `maintenance_plans` (`plan_tier`, `status`, `started_at`/`expires_at`,
`monthly_ticket_allowance`) does not match. The real table:

| Column | Type | Note |
|---|---|---|
| `type` | bigint, FK → `maintenance_types` | Source of "WP Maintenance (Basic)" style names |
| `project_name`, `project_url` | text | |
| `start_date`, `end_date` | timestamp | `end_date` is the real expiry date |
| `man_hours`, `total_man_hours`, `used_man_hours`, `bal_man_hours` | double | Confirms the credit unit is man-hours |
| `sales_id`, `pm_name`, `pm_id`, `project_manager` | | |
| `client_name`, `client_email`, `client_mobile` | | Denormalized, see above |
| `before_expiry` | tinyint, NOT NULL | **A toggle, not a date** — almost certainly the "Expiry (30 Days Before)" switch |
| `date_of_expiry` | tinyint, NOT NULL | **Also a toggle**, confusingly named — likely "Expiry (On Date)" |
| `custom_expiry`, `clinet_email_toggle` (sic, typo preserved in the schema) | | Further alerting config |
| `type_of_hosting`, `type_of_projects` | int | **No lookup table exists anywhere in this schema.** The mapping lives in Laravel's PHP code, not the database. Cannot resolve from SQL alone — need the Laravel enum/config source, or a `SELECT DISTINCT` cross-referenced against the UI's dropdown options |
| `contract_value`, `maintenance_value`, `renewal_rate`, `renewal_rate_amount`, `cr_addon` | | |
| `login_details`, `programmer_detail` | text | `programmer_detail` is the Designer/HTML/CMS free-text blob from the form |
| `maintenance_history` | text | Partial ticket history with refs like `[#29462]` — Freshdesk is the full source, see below |
| `remarks`, `status` | | |

`maintenance_types` (`title`, `color`, `view_order`) is the lookup for `type`.

### An email-reminder system already exists in Laravel too

`maintenance_email_trigger` (per-record: `email_content`, `email_sent_manually`,
`email_sent_cron`, `accepted`, `rejected`) and `maintenance_email_templates`
(per-type config: `expiry_type`, `numberofdays`, `daysweekmonth`, `sendto`,
`sendcc`) are a working, cron-driven renewal-email pipeline, separate from the
one found in the Lark base. **Two existing reminder systems, not zero.**
Phase 9 needs to understand both before adding a third that might disagree
with either.

### Not core to Maintenance Brain v1

- `maintenances_bck01_10_2024`, `maintenances_bck30_05_24`, `users_bck01_10_2024`
  — full historical snapshots. Safe to ignore for live sync.
- `users`, `roles`, `permissions`, `model_has_roles`, `model_has_permissions`,
  `role_has_permissions`, `modules` — full Spatie Laravel RBAC for staff
  (email, `role_id`, `status`, `login_at`). Good match for the Brain's
  `employees.role` later. **Separate from this**, `admins` is a second, simpler
  login table (name/email/password only, no roles) — looks like a legacy or
  superadmin path that predates the RBAC system. Don't conflate the two when
  syncing staff identity.
- `documents` (`category_id`, `services_id`, `upload_type` 1=file/2=link),
  `category`, `services` and `surveys`, `survey_logs`, `stages` — a document
  library plus a client satisfaction survey tool, both denormalized on
  `client_name`/`client_email` free text exactly like `maintenances` (no
  `clients` table anywhere in this database, confirmed — it's the same pattern
  everywhere, not specific to maintenance). Potentially useful for client-360
  context later, not urgent now.
- `project_logs` — IP/session view-tracking on `documents`, analytics only.
- `configurations` — flat key/value settings table, Laravel-internal.
- `telescope_entries`, `telescope_entries_tags`, `telescope_monitoring` —
  Laravel Telescope debug tool tables. Dev-only, not a data source.

### Full schema confirmed 2026-08-14 — all 33 tables, structure only

Extracted every `CREATE TABLE` statement (schema, zero data rows — the full
dump has real plaintext client credentials in `activity_log` and must never be
read broadly) into a local-only `schema_only.sql` and read it end to end. The
sections above already captured everything that changes the Brain's design;
this closes out the remaining detail on the two reminder-system tables, since
Phase 9 explicitly needs to not collide with them:

**`maintenance_email_templates`** (the rule engine, one row per
type × expiry stage): `type` (FK `maintenance_types`), `expiry_type` int,
`numberofdays` int, `daysweekmonth` varchar, `email_type` int, `subject`,
`content`, `sendto`, `sendcc`. **`expiry_type` and `email_type` are int codes
with no lookup table anywhere in the schema** — the same class of problem as
`type_of_hosting`/`type_of_projects`, needs the Laravel PHP source, not a
guess.

**`maientance_email_trigger`** (sic, typo preserved as the real table name —
the execution log, one row per send): `maientance_id` (FK `maintenances`),
`email_content`, `email_sent_manually` int, `email_sent_cron` int (confirms
this is genuinely cron-driven, not just manually triggered),
`client_signature`, `cctoemail`, `sales_email`, `pdf_name`, `accepted` int,
`rejected` int, `designation`. **This is more than a reminder email** — the
`pdf_name` + `client_signature` + `accepted`/`rejected` columns describe a
renewal quote/PDF generation and client e-signature acceptance flow, not just
an alert. Any Phase 9 proactive-renewal work needs to know this exists before
designing an AI action here, or it risks sending a second, competing
acceptance flow alongside a working one.

### `maintenance_types` — the real lookup, confirmed 2026-08-14

`SELECT * FROM maintenance_types` — 25 rows. `plan_type` in `maintenance_plans`
stores the resolved title (denormalized); `laravel_type_id` keeps the source
id so the mapping survives a Laravel-side rename and stays traceable.

| id | title |
|---|---|
| 7 | Website Maintenance (Free) |
| 8 | Annual Renewal Warranty (AWR) |
| 9 | Search Engine Optimization (SEO) |
| 10 | Search Engine Marketing (SEM) |
| 11 | Social Media Marketing (SMM) |
| 12 | Service Credits (SC) |
| 13 | Website Maintenance (Gold) |
| 14 | Website Maintenance (Platinum) |
| 15 | Shopify Maintenance (Turquoise) |
| 16 | Shopify Maintenance (Diamond) |
| 17 | Custom Maintenance |
| 18 | Custom Service Credits (CSC) |
| 19 | Shopify Maintenance (Plus) |
| 20 | Others |
| 21 | WP Maintenance (Basic) |
| 22 | WP Maintenance (Optimize) |
| 23 | WP Maintenance (Compliance) |
| 24 | WP Maintenance (Secure) |
| 26 | Trigger Acceptance *(sic — internal marker, likely not a real plan a client is sold)* |
| 27 | Shopify Guarantee (3-month) |
| 28 | Shopify Maintenance (Lite) |
| 29 | Shopify Maintenance (Core) |
| 30 | Shopify Maintenance (Pro) |

### `status` is a numeric code, not free text — corrected in `0006`

`maintenances.status` is `tinyint`. `0001` originally declared the Brain's
column as `status text`, which was wrong — caught after actually seeing
sample rows, where every "Ongoing"-looking record consistently shows `2`.
Renamed to `status_raw int` in `supabase/migrations/0006_maintenance_plan_corrections.sql`
(needed as a real migration, not an in-place edit, since `0001` was already
applied to the live project by the time this was caught). One observed value
is not a confirmed mapping — do not assume 1/2/3 = draft/ongoing/closed
without checking `SELECT DISTINCT status FROM maintenances` against the UI's
own status labels.

### Client identity resolution — email alone is not enough

Real sample rows (id 1–25, an early bulk-imported batch) show `client_name`
and `client_email` **frequently `NULL`**, while `project_name` and
`project_url` are populated on nearly every row. Confirmed by Rupash: **in
practice, Verz staff look maintenance records up by domain name, company
name, or client name — not email.**

This changes the sync design from what was assumed earlier: matching
`contacts.email` cannot be the primary resolution path, since a large
fraction of historical rows have no email to match on at all.
`websites.primary_url` (matched against `maintenances.project_url`) is the
more reliably populated key and should be tried first, with `client_name`
text matching as a fallback and `client_email` as a bonus signal when
present, not the primary key. The flagged-for-review queue for ambiguous
matches (same pattern as the `service_lines` unmatched-rows queue) still
applies — this changes which signal is tried first, not the review-don't-
silently-merge principle.

### Open questions before writing the sync migration

1. What do `type_of_hosting` and `type_of_projects` integer values map to?
   `SELECT DISTINCT type_of_hosting, type_of_projects FROM maintenances`
   was run — 43 distinct pairs came back, but as **bare integers with no
   accompanying labels**, and no lookup table exists anywhere in this
   database for either column (confirmed against the full table list). The
   only way to resolve this is the Laravel codebase's enum/config source
   (likely a PHP array or enum class, not a migration or seeder). Storing as
   `hosting_type_raw`/`project_type_raw` (plain int) until then — not guessed
   at, not blocking anything.
2. Full confirmation of the `status` numeric scheme (see above) —
   `SELECT DISTINCT status FROM maintenances` cross-referenced against the
   UI's status labels.

| Data | Source | Authority |
|---|---|---|
| Maintenance contracts, clients, projects, PM/sales/designer assignment, man-hours | **Laravel** (`digital.verzdesign.com/maintenance-listing`) | System of record |
| Domain, hosting, SSL, Cloudflare renewals and expiry | **Lark Sheet** (`EQg5sSWnehTZmmtsvodlGmObg4c`) | System of record, and the basis for billing |
| Ticket history | **Freshdesk** | System of record. Laravel's `Maintenance History` field holds only a partial extract with ticket refs like `[#29462]` |
| Registrar expiry, live certificate expiry | RDAP / TLS handshake | Verification only, never overrides the sheet |

## Laravel: the maintenance record

Field list taken from the View Maintenance form. Column names still to be
confirmed from the schema dump; see `docs/PHASE1_DISCOVERY.md` step 2.

Package type combines platform and tier in one value: `WP Maintenance (Basic)`,
`WP Maintenance (Optimize)`, `Shopify Maintenance (Turquoise)`. Status is
`Ongoing`. Man-hours are tracked as total / used / balance, which answers what
the scaffold's `service_credits` table was guessing at: **the credit unit is
man-hours**.

Three things sit on the maintenance record that the scaffold modelled
elsewhere, and the scaffold was wrong:

- Client name, email and mobile are denormalised onto the record, not in a
  separate `contacts` table.
- `Type of Hosting Plan` (for example `Client's Own Hosting`) is a field here,
  not a row in a hosting table.
- `Designer/HTML/CMS Name` is one free-text blob (`Designer - … / HTML - Hmy /
  CMS - Chandan`), not three employee foreign keys.

**Expiry alerting already exists.** Each record has `Expiry (30 Days Before)`
and `Expiry (On Date)` toggles plus a per-row Trigger URL, and the ticketing
system emails the client from these today. The AI risk-scoring layer in Phase 9
is additive to this, not a replacement. Understand the existing path before
touching it.

## Lark Base: service lines

**Confirmed against the live API 2026-08-14**, not screenshots. What was
called a "Lark Sheet" throughout planning is actually a **Lark Base table**
embedded as a tab inside a Sheets document — different resource type, different
API, different auth scopes. The `/sheets/` URL is real and works as an entry
point, but the token in that URL is the *spreadsheet* token, not the *base*
token, and the two must not be conflated:

```bash
# Resolve spreadsheet_token -> the real base identifiers first
lark-cli sheets +workbook-info --spreadsheet-token EQg5sSWnehTZmmtsvodlGmObg4c
```

```json
{
  "sheets": [{
    "sheet_id": "aGF9OW",
    "sheet_name": "All Items",
    "resource_type": "bitable",
    "bitable_app_token": "PObYbXjrPao8Pmsg2w1ldp8UgSe",
    "bitable_table_id": "tble3mRutryUkkRL"
  }]
}
```

Every `base +record-list` / `+field-list` call needs `bitable_app_token` as
`--base-token` and `bitable_table_id` as `--table-id`. This is a **test base**,
confirmed by Rupash, not the production renewals base — swapping to production
later is a `LARK_SHEET_TOKEN` env change, but re-run `+workbook-info` against
the new token and re-verify the field set below before trusting it; a
different base is not guaranteed to share this schema.

It is **hierarchical, and the hierarchy is a real relation** — better than
first assumed from screenshots alone. Every child record carries a `Parent
items` field of type `link`, holding `[{"id": "<parent_record_id>"}]`. No
carry-forward heuristic is needed; the sync reads this directly.

```
KBL Healthcare Pte Ltd                     id: reczh8xLXZ           <- parent
  Domain: www.kblhealthcaregroup.com.sg    id: recdmEBH1A, parent: reczh8xLXZ
  Hosting: Business 40                     id: recpfkbi9U, parent: reczh8xLXZ
```

### Full field list (29 fields, confirmed via `+field-list`)

| Field | Type | Notes |
|---|---|---|
| `Task Description` | text | Raw description; carries the domain name for domain lines |
| `Start Date` | datetime | |
| `Date of Expiry` | datetime | Billing source of truth |
| `Status` | **formula** | Computed by Lark from Date of Expiry, not human-entered. This is why it can't meaningfully disagree with the expiry date — see the authority rule below |
| `Domain Linked` | text | Reliable for hosting lines |
| `Yrs Purchased` | **formula** | Also computed, not entered |
| `Provider` | select, returned as `["Vodien"]` | Single-select, API wraps it in an array |
| `Renew Note` | select, returned as `["Reply No Renew"]` | Commentary only, see authority rule |
| `Remarks` | text | |
| `Address` | text | |
| `Email Address` | text | |
| `POC Name` | text | |
| `Contact No.` | text | Not previously known from screenshots |
| `Price` | number, currency SGD | |
| `Last purchased Date` | text (not datetime — inconsistent with Start Date/Date of Expiry) | |
| `Owner` | user, multiple | Same two people (`Jie Ying / JY`, `John Rañola`) across every sampled record — looks like a table-level default rather than per-client, needs more rows to confirm |
| `Parent items` | **link** | The real hierarchy. Value is `[{"id": "<parent record id>"}]` |
| **Reminder tracking** (not previously known) | | |
| `1 Month Before`, `1st Remind`, `2nd Remind`, `3rd Reminder`, `Final Reminder`, `Final Reminder (2)` | datetime | Scheduled reminder dates |
| `1 Month Email`, `R1 Done`, `R2 Done`, `R3 Done`, `Final Done`, `Final Done (2)` | checkbox | Whether each reminder fired/was actioned |

**The reminder-tracking fields are a new finding, not something the plan
anticipated.** This base already has a per-record reminder cadence (1 month
before, then staged reminders up to a final one) with completion checkboxes.
Before building Phase 9's proactive sweep, find out what drives these —
Lark's own Automation feature, an external script, or manual entry — so the
new work complements it instead of running a second, disagreeing reminder
system alongside it.

Controlled vocabularies observed:

- **Status**: `Active`, `Expired`
- **Renew Note**: `Renewed`, `Let Expire`, `Reply No Renew`, `To Renew`,
  `No Reply`, `Migrating out`, `Closed Down`, `Not Under Us`
- **Provider**: `GCE Hosting`, `Vodien`, `Others`, `Maintenance`

Line type is **not** a column. It is encoded in the free-text description and
must be classified on import:

| Description pattern | `line_type` |
|---|---|
| `Business 40`, `Business 80`, `Business 40 PLUS`, `ISV20`, `Vodien 1SV20`, `Vodien 15GB Web Value`, `VPS Managed GCE` | `hosting` |
| `Domain: …`, `Domain Name: …` | `domain` |
| `RapidSSL` | `ssl` |
| `Cloudflare Pro` | `cdn` |
| `Annual MT Service` | `maintenance` |

This is a good fit for the cheap model tier (`claude-haiku-4-5`) with a strict
enum output, over a few hundred rows, once. Anything the classifier is not
confident about lands as `other` and gets reviewed by hand. It must never guess
`hosting` as a default, because a misfiled line silently disappears from renewal
sweeps.

### Joining a sheet row to a Laravel client

Via the `Domain Linked` column, normalised: lowercase, strip scheme, strip
leading `www.`. Matched against the Laravel project URL. Expect this to fail for
a meaningful minority of rows on the first pass, which is what
`service_lines.client_id is null` and the unmatched index are for. That queue
gets worked by hand, not guessed at.

### Data quality to expect on import

All of these are visible in the current sheet. The importer writes to a staging
table and produces a validation report **before** anything lands in
`service_lines`; none of them should be silently coerced.

1. **Orphan rows.** Row 11 has an expiry date and a status but no description
   and no parent. Rows 4, 5 and 6 (`Domain: www.niubify.sg`, `Business 20`,
   `ISV15 Vodien`) sit at top level with no parent company.
2. **Near-duplicate parents.** `Mount Faber Leisure Group` and `Mount Faber
   Leisure Group (Ticketing Portal)` are separate parents. One row is literally
   labelled `SimplyWills (Duplicate)`.
3. **Multi-value cells.** Email Address regularly holds several addresses
   separated by `;`, `/` or whitespace. Hence `poc_emails text[]`.
4. **Annotations inside the description.** `(added recently John)`,
   `(renew until 2026)`, `(Duplicate)`. These carry real information and belong
   in `remarks`, not in `plan_name`.
5. **Stray values in typed columns.** `Season Culture Pte Ltd` has `richmond` in
   Domain Linked, which is not a domain and looks like a cross-reference to the
   separate `Richmond RB` company.
6. **Dates are `DD/MM/YYYY`.** Parse explicitly. Never let a library infer, or
   `04/01/2022` silently becomes 4 January in one place and 1 April in another.
7. **Mixed link and plain text** in Domain Linked: some cells are hyperlinks,
   some are bare text (`www.momentum.asia`).
8. **Prices carry symbols, separators and truncation** (`$4,500.00`,
   `$10,000…`). Strip to numeric, keep the raw string if it will not parse.
9. **Status and Renew Note disagree.** Several rows are `Expired` with
   `Renewed`. Resolved: see the authority rules below. Not a data-quality
   problem, and not something to reconcile.

## Authoritative rules

Confirmed by Rupash 2026-08-14. These are business rules, not inferences, and
nothing should quietly diverge from them.

### What decides whether something is expiring

**`Date of Expiry` and `Status`. Nothing else.**

Confirmed by Rupash as a business rule, and confirmed a second, independent way
by the API: `Status` is a **formula field**, computed by Lark from
`Date of Expiry`. It is not something anyone types in. `Renew Note` is a
separate `select` field, edited by hand, with no formula tying it to either.
`Renewed`, `Let Expire`, `Reply No Renew`, `To Renew`, `No Reply`,
`Migrating out`, `Closed Down`, `Not Under Us` are notes a human left for
another human. They are useful context to show alongside an alert, and they
must **never** gate whether the alert fires.

So a row reading `Status: Expired` with `Renew Note: Renewed` is not a
contradiction to reconcile: the status column is the answer, the note is
commentary. `v_upcoming_expiries` filters on `status` and `expires_at` only, and
carries `renew_note` through as display context.

> The tempting mistake is to treat `Renew Note: Renewed` as evidence the row is
> actually fine and suppress the alert. That inverts the authority: it would
> hide a genuinely expired service because somebody once typed a note.

### Where the domain name lives

**Both columns, and both must be checked.**

- `Domain Linked` is the dedicated column, and is the reliable source for
  **hosting** lines: a hosting row's associated domain is recorded there.
- `Task Description` also carries it, especially for **domain** lines, where the
  row reads `Domain: luckyboy.sg` or `Domain Name: www.clayable.sg`.

The importer extracts from both and cross-checks, rather than picking one by
line type: sometimes only one is populated, and when both are, a mismatch is
worth flagging rather than silently preferring one. Normalisation is the same
either way: lowercase, strip scheme, strip leading `www.`.

## Why expiry is stored twice

`expires_at` is Verz's record and is what billing runs on. `registrar_expires_at`
(RDAP) and `tls_expires_at` (live handshake) are observed independently.

Neither overrides the other. The point is the **gap**: a domain the sheet calls
Active until 2027 that the registrar says lapsed last month is a problem worth
surfacing today, and no single source would have told you. `v_expiry_discrepancies`
in `0005` is that report.
