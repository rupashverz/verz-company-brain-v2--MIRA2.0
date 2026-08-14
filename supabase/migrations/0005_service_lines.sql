-- Verz Company Brain — 0005: service lines
--
-- Replaces the domains / hosting_plans / ssl_certificates / cloudflare_configs
-- split from 0001 with a single table, because that split did not match the
-- source data.
--
-- SOURCE: confirmed against the live Lark API on 2026-08-14 (test base, not
-- production — see below). It is a Lark BASE table, not a plain spreadsheet
-- grid, despite the /sheets/ URL — the URL is a Sheets document with this
-- table embedded as one tab. Identifiers:
--   spreadsheet_token  EQg5sSWnehTZmmtsvodlGmObg4c  (the /sheets/ URL)
--   bitable_app_token  PObYbXjrPao8Pmsg2w1ldp8UgSe  (the actual Base)
--   bitable_table_id   tble3mRutryUkkRL             ("All Items" table)
-- Get app_token/table_id from spreadsheet_token via
-- `lark-cli sheets +workbook-info --spreadsheet-token <token>` — do not assume
-- the URL token doubles as the base token, it does not.
--
-- It is hierarchical, and — better than first assumed — the hierarchy is a
-- real relation, not a visual indent to reconstruct. Every child record has a
-- `Parent items` field of type `link` holding `[{"id": "<parent_record_id>"}]`.
-- No heuristic needed; the sync reads this directly.
--
--   Season Culture Pte Ltd                              <- parent (company)
--     Business 40         17/05/2024  17/05/2025  Expired  Let Expire
--     Domain: luckyboy.sg 17/05/2024  17/05/2027  Active   Renewed
--
-- `Status` and `Yrs Purchased` are `formula` field types, computed by Lark
-- itself — Status off Date of Expiry (and presumably Start Date). This is
-- confirmation, not just Rupash's preference, of the authority rule below:
-- Status is definitionally derived from the expiry date, so a mismatch with
-- Renew Note (a separate, human-edited select field) was never a
-- contradiction to reconcile — the two fields have no relationship to each
-- other by construction.
--
-- The sheet Rupash provided is explicitly a TEST base, not the production
-- renewals base. Swapping the token is a one-line env change
-- (LARK_SHEET_TOKEN); the structure (fields, types, the parent link) should be
-- re-verified against production before trusting it, since a different base
-- is not guaranteed to share this exact field set.
--
-- Why one table instead of four:
--   1. The sync is lossless. A sheet row maps to a service_lines row with no
--      decision about which of four tables it belongs in.
--   2. "What expires in the next N days" is the core proactive-maintenance
--      query. Here it is one indexed scan, not a four-way UNION.
--   3. New product types appear in this sheet regularly (Cloudflare Pro,
--      Annual MT Service, RapidSSL). Those need no schema change.
--   4. The type-specific fields are sparse and low-cardinality, which is what
--      jsonb is for.
--
-- The four original tables are dropped rather than migrated: nothing has ever
-- been written to them.

-- ---------------------------------------------------------------------------
-- Drop the superseded split. Safe: these tables have never held a row.
-- ---------------------------------------------------------------------------
drop table if exists cloudflare_configs cascade;
drop table if exists ssl_certificates cascade;
drop table if exists hosting_plans cascade;
drop table if exists domains cascade;

-- ---------------------------------------------------------------------------
-- service_lines
-- ---------------------------------------------------------------------------
create table if not exists service_lines (
  id uuid primary key default gen_random_uuid(),

  -- Join keys. Lark's own record id (e.g. "recdmEBH1A") — real and stable, not
  -- a guess. This is what /record-list returns per row, so the sync is
  -- idempotent for free; no hashing scheme needed.
  lark_record_id text unique,
  client_id uuid references clients(id) on delete set null,
  website_id uuid references websites(id) on delete set null,

  -- The record id from the `Parent items` link field, e.g. "reczh8xLXZ".
  -- Self-referencing rather than a foreign key to this same table's id column,
  -- because rows sync in one pass with no guaranteed parent-before-child
  -- ordering; resolve to service_lines.id in application code after the batch
  -- lands, the same way client_id resolves after clients sync.
  lark_parent_record_id text,

  -- The sheet's parent row (its Task Description), kept verbatim even after
  -- client_id resolves, so an unmatched line is still attributable to a
  -- company by name without a join.
  parent_company_name text,

  -- What kind of thing this is. Derived from the free-text description, which
  -- is why the raw text is kept alongside: classification is reversible and
  -- auditable rather than lossy.
  --   hosting      Business 40 / Business 80 / ISV20 / VPS Managed GCE / ...
  --   domain       "Domain: luckyboy.sg", "Domain Name: www.clayable.sg"
  --   ssl          RapidSSL
  --   cdn          Cloudflare Pro
  --   maintenance  Annual MT Service
  --   other        anything unclassified — must never silently become 'hosting'
  line_type text not null default 'other'
    check (line_type in ('hosting','domain','ssl','cdn','maintenance','other')),

  description text not null,          -- raw sheet text, never edited
  plan_name text,                     -- normalised, e.g. 'Business 40'

  -- Normalised for joining: lowercased, scheme and leading www. stripped.
  -- This is how a sheet row finds its Laravel project.
  --
  -- Sourced from BOTH sheet columns, not one: the "Domain Linked" column is
  -- reliable for hosting lines, while domain lines usually carry the name in
  -- "Task Description" instead ("Domain: luckyboy.sg"). The importer reads both
  -- and records a sync warning when they disagree rather than preferring one.
  domain_linked text,

  -- What "Task Description" yielded, kept separate so a disagreement between
  -- the two columns stays visible instead of being flattened away.
  domain_from_description text,

  provider text,                      -- GCE Hosting | Vodien | Others | Maintenance
  start_date date,

  -- BILLING SOURCE OF TRUTH. Verz invoices against this date, not against the
  -- registrar. See registrar_expires_at below for the verification layer.
  expires_at date,

  -- AUTHORITATIVE, together with expires_at, for deciding whether something is
  -- expiring. Confirmed with Rupash 2026-08-14, and confirmed a second way by
  -- the source itself: in the live base this is a `formula` field type,
  -- computed by Lark from Date of Expiry (and presumably Start Date) — not a
  -- human-entered value. That is why it can never usefully disagree with
  -- expires_at; the two are the same fact by construction, not by convention.
  status text,                        -- Active | Expired

  -- COMMENTARY ONLY. Renewed | Let Expire | Reply No Renew | To Renew |
  -- No Reply | Migrating out | Closed Down | Not Under Us.
  --
  -- A `select` field: a note one human left for another, editable independent
  -- of status/expires_at. Show it beside an alert for context; never let it
  -- decide whether the alert fires. A row reading status='Expired' with
  -- renew_note='Renewed' is not a contradiction to reconcile — status is
  -- computed from the expiry date and renew_note is not, so the two fields
  -- have no relationship to each other by design. Treating the note as
  -- evidence the row is fine would suppress alerts on genuinely expired
  -- services.
  renew_note text,
  years_purchased numeric(4,1),        -- also a formula field in the source
  price numeric(12,2),
  currency text not null default 'SGD',
  last_purchased_at date,

  -- Contact detail lives on the line in the sheet, not in a contacts table.
  -- Modelled as an array because one cell routinely holds several addresses
  -- separated by ';', '/' or whitespace.
  poc_name text,
  poc_emails text[] not null default '{}',
  address text,
  remarks text,

  -- Type-specific extras: registrar, ssl issuer, cloudflare zone id, and so on.
  details jsonb not null default '{}'::jsonb,

  -- ---- Verification layer -------------------------------------------------
  -- Independently observed truth, for domains and SSL only. The sheet stays
  -- authoritative for billing; these exist so drift is detectable rather than
  -- discovered by a client. A gap between expires_at and one of these is a
  -- data-quality alarm, which is worth more than either figure alone.
  registrar_expires_at date,          -- RDAP lookup
  tls_expires_at date,                -- live TLS handshake
  verified_at timestamptz,
  verification_error text,            -- why the last check failed, if it did

  -- ---- Sync bookkeeping ---------------------------------------------------
  synced_at timestamptz,
  sync_warnings text[] not null default '{}',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Expiry sweeps are the hot path: "everything expiring in N days", usually
-- filtered to lines still considered active.
create index if not exists idx_service_lines_expiry
  on service_lines(expires_at)
  where status is distinct from 'Expired';

create index if not exists idx_service_lines_parent on service_lines(lark_parent_record_id);
create index if not exists idx_service_lines_client on service_lines(client_id);
create index if not exists idx_service_lines_website on service_lines(website_id);
create index if not exists idx_service_lines_domain on service_lines(domain_linked);
create index if not exists idx_service_lines_type_expiry on service_lines(line_type, expires_at);

-- Lines that have not been matched to a client yet. Expected to be non-empty
-- after the first sync; it is the manual reconciliation queue, not an error.
create index if not exists idx_service_lines_unmatched
  on service_lines(parent_company_name)
  where client_id is null;

drop trigger if exists trg_set_updated_at on service_lines;
create trigger trg_set_updated_at before update on service_lines
  for each row execute function set_updated_at();

-- 0004 (RLS baseline) predates this table, so it isn't in that migration's
-- policy loop. Same shape as every table there: RLS on, authenticated reads
-- everything, no write policy (writes go through the service role only).
-- See 0004's header comment for the full rationale.
alter table service_lines enable row level security;

drop policy if exists service_lines_read_authenticated on service_lines;
create policy service_lines_read_authenticated on service_lines
  for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Views
-- ---------------------------------------------------------------------------

-- Everything due in the next 60 days, newest expiry last. Drives the morning
-- sweep and the "what needs renewing" question.
create or replace view v_upcoming_expiries as
select
  sl.id,
  sl.client_id,
  coalesce(c.name, sl.parent_company_name) as company,
  sl.line_type,
  sl.description,
  sl.plan_name,
  sl.domain_linked,
  sl.provider,
  sl.expires_at,
  (sl.expires_at - current_date) as days_left,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.poc_name,
  sl.poc_emails
from service_lines sl
left join clients c on c.id = sl.client_id
where sl.expires_at is not null
  and sl.status is distinct from 'Expired'
  and sl.expires_at between current_date - interval '30 days'
                        and current_date + interval '60 days'
order by sl.expires_at;

-- The alarm. Any line where our record and independently observed reality
-- disagree by more than a week, or where the sheet says active but the
-- registrar says it already lapsed.
create or replace view v_expiry_discrepancies as
select
  sl.id,
  coalesce(c.name, sl.parent_company_name) as company,
  sl.line_type,
  sl.description,
  sl.domain_linked,
  sl.expires_at             as our_record,
  sl.registrar_expires_at,
  sl.tls_expires_at,
  abs(sl.expires_at - sl.registrar_expires_at) as registrar_gap_days,
  abs(sl.expires_at - sl.tls_expires_at)       as tls_gap_days,
  sl.verified_at
from service_lines sl
left join clients c on c.id = sl.client_id
where sl.verified_at is not null
  and (
        (sl.registrar_expires_at is not null
          and abs(sl.expires_at - sl.registrar_expires_at) > 7)
     or (sl.tls_expires_at is not null
          and abs(sl.expires_at - sl.tls_expires_at) > 7)
     or (sl.registrar_expires_at is not null
          and sl.registrar_expires_at < current_date
          and sl.status = 'Active')
      )
order by registrar_gap_days desc nulls last;

comment on table service_lines is
  'Renewable service lines synced from the Lark Sheet. One row per sheet child row. expires_at is the billing source of truth; registrar_expires_at and tls_expires_at are independent verification, not overrides.';
