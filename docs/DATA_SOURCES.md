# Data sources

Confirmed 2026-08-14 against the live systems. This supersedes the guesses in
`docs/DATA_MODEL.md`, which assumed everything came from Laravel.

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
