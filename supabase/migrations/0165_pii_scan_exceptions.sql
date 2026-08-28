-- Verz Company Brain — 0165: pii_scan_exceptions — a narrow, per-document,
-- per-credential exception to the PII/credential scanner (16.B.2), so ONE
-- deliberately-shared credential can stay unredacted without weakening
-- enforce mode for anything else.
--
-- WHY THIS EXISTS. Rupash, directly, about the shared UptimeRobot monitoring
-- account already in the "Maintenance Report" SOP: "This password is okay
-- and not something that is sensitive. I wanted to allow our team to have
-- access of this password." His decision, not a technical one to override.
--
-- The first attempt at honouring it was BRAIN_PII_SCAN -> 'flag', a global
-- setting. That was wrong, caught by the gate suite rather than reasoned out
-- in advance: 'flag' is read by THREE real write paths, not one —
-- scripts/sync-lark-wiki.mjs (the wiki corpus this request was actually
-- about), lib/brain/teaching.ts (every human correction written to
-- persistent_memory) and scripts/synthesis-write.mjs (AI-synthesized ticket
-- content) — and flipping it silently stopped redacting credentials in the
-- other two as well. Proven live: a synthetic AWS-key-shaped fixture in
-- evals/teaching.mjs survived into persistent_memory unredacted the moment
-- the setting changed, which is exactly the failure this table exists to
-- prevent from recurring. Reverted immediately; enforce stayed the answer
-- for teaching.ts and synthesis-write.mjs, which never asked to change.
--
-- SCOPED THREE WAYS, EACH FOR A DIFFERENT REASON:
--
--   1. (source, source_url) — the SAME identity knowledge_documents already
--      uses (sync-lark-wiki.mjs's own `onConflict: "source,source_url"`).
--      An exception for THIS document does not touch any other one in the
--      16-document corpus, let alone teaching.ts or synthesis-write.mjs,
--      which have no document identity of this shape to match against at
--      all — this table is consulted from exactly one call site.
--   2. rule_key — which PII_RULES.key (lib/brain/pii-scan.ts) this exempts.
--      A document approved for one credential-assignment finding is not
--      approved for a provider-key or bearer-jwt finding added later.
--   3. value_hash — sha256 of the exact matched value (PiiHit.cutText), NOT
--      the value itself. A second, genuinely accidental credential added to
--      the SAME document later, matching the SAME rule, hashes to something
--      different and is still caught — rule_key alone would have missed
--      that. Storing the plaintext instead would violate pii-scan.ts's own
--      stated rule: "Rule and byte offset only ever appear in any output;
--      the matched text does not."
--
-- Deliberately NOT a broader allowlist keyed on document or rule alone —
-- either would be the identical mistake the global setting just made, one
-- layer narrower.
create table if not exists pii_scan_exceptions (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  source_url text not null,
  rule_key text not null,
  -- sha256 hex digest, 64 lowercase hex characters. Enforced by shape, not
  -- by trusting the caller, for the same reason a checksum validates an
  -- NRIC in pii-scan.ts: a malformed value here is a bug worth refusing
  -- loudly rather than an exception that silently never matches.
  value_hash text not null check (value_hash ~ '^[0-9a-f]{64}$'),
  reason text not null,
  approved_by_employee_id uuid not null references employees(id),
  approved_at timestamptz not null default now(),
  active boolean not null default true,
  -- Same shape as persistent_memory's own active/deactivated_at pair (0151):
  -- a deactivated row must say when, an active one must not carry a
  -- deactivation timestamp that contradicts its own flag.
  deactivated_at timestamptz,
  deactivated_by_employee_id uuid references employees(id),
  constraint pii_scan_exceptions_deactivation_matches_flag check (
    (active and deactivated_at is null and deactivated_by_employee_id is null)
    or (not active and deactivated_at is not null)
  ),
  unique (source, source_url, rule_key, value_hash)
);

comment on table pii_scan_exceptions is
  '16.B.2.7 — a specific, reviewed credential that the PII scanner (lib/brain/pii-scan.ts) must not redact or fail the sync over, scoped to one document and one exact value by hash. Consulted only by scripts/sync-lark-wiki.mjs; lib/brain/teaching.ts and scripts/synthesis-write.mjs are untouched by this table and stay always-enforced.';
comment on column pii_scan_exceptions.value_hash is
  'sha256 hex of the exact matched credential value (PiiHit.cutText from findPii()) — never the value itself. See pii-scan.ts hashSecretValue().';

-- SAME POLICY SHAPE AS EVERY OTHER TABLE IN THIS SCHEMA (0004\0029, restated
-- at 0080): RLS on, one select policy for authenticated, no insert/update/
-- delete policy — writes go through the service role only.
alter table pii_scan_exceptions enable row level security;

create policy "pii_scan_exceptions readable by authenticated"
  on pii_scan_exceptions for select
  to authenticated
  using (true);

do $$
begin
  if not exists (
    select 1 from information_schema.tables
    where table_name = 'pii_scan_exceptions'
  ) then
    raise exception '0165: pii_scan_exceptions did not attach.';
  end if;

  if not exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relname = 'pii_scan_exceptions' and n.nspname = 'public' and c.relrowsecurity
  ) then
    raise exception '0165: RLS did not enable on pii_scan_exceptions.';
  end if;

  if not exists (
    select 1 from information_schema.check_constraints
     where constraint_name = 'pii_scan_exceptions_deactivation_matches_flag'
  ) then
    raise exception '0165: pii_scan_exceptions_deactivation_matches_flag constraint did not attach.';
  end if;
end $$;
