-- 0127 — ROADMAP 16.B.2. PII and credential scan on knowledge ingestion.
--
-- The scan itself is code (`lib/brain/pii-scan.ts`), called by
-- `scripts/sync-lark-wiki.mjs` in the same change — §13, a column ships with
-- its reader and its writer or it is a claim nobody checks. This migration
-- exists for the two things code cannot hold: a switch somebody can turn
-- without a deploy, and a verdict that outlives a sync run's stdout.
--
-- ════════════════════════════════════════════════════════════════════════════
-- WHAT WAS MEASURED FIRST, AND THE ONE FINDING THAT IS NOT A DRILL
-- ════════════════════════════════════════════════════════════════════════════
--
-- `node scripts/pii-measure.mjs`, live v2, 2026-08-24, all 16 rows of
-- `knowledge_documents` (15 Lark Wiki SOPs + 1 `manual` fixture, 127.2 KB):
--
--     credential-assignment      1   the shared UptimeRobot account password,
--                                    in plaintext, in the "Maintenance Report"
--                                    SOP, printed beside the eight support+N@
--                                    mailboxes it unlocks
--     everything else            0   no NRIC/FIN, no payment card, no private
--                                    key, no provider API key, no JWT, no
--                                    credential-bearing URL, no address
--
-- **Unlike 16.B.1, the threat here is not prospective.** That item shipped a
-- guard against an attack the corpus did not contain, and said so. This one
-- found a live, valid, third-party credential covering the uptime monitoring of
-- every client site Verz maintains, sitting in a table that `search_knowledge()`
-- returns WHOLE — `knowledge_documents` has no per-field gating at all, a
-- boundary `synthesis-redact.ts` already documents from the other side. Every
-- one of the 126 people on the whitelist could have asked MIRA for it.
--
-- CLAUDE.md already recorded that plaintext client credentials exist in the
-- Laravel `activity_log`. This is the same class of problem in the corpus
-- somebody deliberately curated, which is the more surprising half.
--
-- ════════════════════════════════════════════════════════════════════════════
-- TWO FAMILIES, TWO BEHAVIOURS. THE ARGUMENT, BECAUSE THE ITEM IS ONE LINE.
-- ════════════════════════════════════════════════════════════════════════════
--
-- The standing direction in this repo is that an unrecognised case takes the
-- strict path. Applied naively that means "block the ingest", and it is wrong
-- here in a way worth spelling out, because the reasoning is not obvious:
--
--   BLOCKING A DOCUMENT THAT IS ALREADY IN THE TABLE IS WORSE THAN DOING
--   NOTHING. The sync is an upsert over 15 documents that already exist. A
--   scanner that refuses to WRITE the offending document leaves the previous
--   copy — the one containing the password, ingested before any of this
--   existed — live and searchable, while the run reports that it protected
--   you. That is a control that looks configured and is not: `client.money`
--   again, wearing a security badge.
--
-- So the strict path here is strict about the DESTINATION, not the transaction:
--
--   secret    the span is REPLACED with a placeholder and the document is
--             written, and the run then EXITS NON-ZERO naming the document.
--             Redacting our copy does not fix the leak — the password is still
--             in Lark and still valid on the vendor's account — and the only
--             real remediation is rotation, which no redactor can perform. A
--             scan that silently cleaned it would let everyone believe the
--             problem was handled. Loud and clean, not quiet and clean.
--
--   personal  FLAGGED, written unchanged, recorded. There is no automated
--             remediation for a name or a number that is not a guess, and the
--             cost of a wrong block is MIRA's entire knowledge base going
--             quiet on a Friday over a regex's opinion. A scanner that does
--             that gets switched off, and then the credential rule goes with
--             it. The flag is what keeps the useful half alive.
--
-- The placeholder is `[credential removed: rotate this secret]` and never an
-- empty string, for the reason `MONEY_PLACEHOLDER` gives: an absent value reads
-- as "there was no password here", which is a more comfortable claim than the
-- true one.
--
-- ════════════════════════════════════════════════════════════════════════════
-- APPLYING THIS MIGRATION DOES NOT CLEAN THE EXISTING ROW. READ THIS.
-- ════════════════════════════════════════════════════════════════════════════
--
-- There is no backfill here and there deliberately cannot be one: the redaction
-- is a JavaScript regex pass, not something a SQL UPDATE can reproduce, and a
-- hand-written `regexp_replace` in this file would be a SECOND implementation
-- of the rules — the duplication this repo keeps re-learning about
-- `readFixtureDates()` and about `canonical_domain()`'s JS twin.
--
-- The row is cleaned by RE-RUNNING THE SYNC. Until then `pii_verdict` is NULL
-- on all 16 rows, which reads correctly as "not scanned" rather than as clean.
-- The full remediation, in order, and only the first one closes the exposure:
--
--   1. rotate the credential on the vendor's account
--   2. remove it from the Lark document
--   3. `node scripts/sync-lark-wiki.mjs`
--
-- `scripts/pii-measure.mjs` prints those three lines and exits non-zero for as
-- long as step 3 has not happened.
--
-- ════════════════════════════════════════════════════════════════════════════
-- A FINDING MUST NOT BECOME A SECOND COPY OF THE THING IT FOUND
-- ════════════════════════════════════════════════════════════════════════════
--
-- The obvious design is a `knowledge_pii_findings` table with the rule, the
-- document, the offset and THE MATCHED TEXT. The matched text is the password.
-- Storing it would create a permanent second copy of the credential in a column
-- nobody thinks of as sensitive, un-redacted, in every nightly backup — and the
-- backup goes to git, which CLAUDE.md already flags as putting real client data
-- in a repository. The scan would have made the exposure worse.
--
-- So: rule keys only, on the row they describe. The matched span is printed to
-- the operator's console at run time and is written nowhere. `pii-measure.mjs`
-- withholds it even there unless `--show-secrets` is typed out.
--
-- NO NEW TABLE also means NO NEW RLS SURFACE. `knowledge_documents` has had row
-- level security since 0004 and a column inherits it. Stated explicitly because
-- this repo has shipped a table with RLS silently off before, live-exposed
-- through the anon key.
--
-- ── THE MIGRATE-BEFORE-DEPLOY WINDOW IS HARMLESS HERE ───────────────────────
--
-- Both columns are additive and nullable, and the only writer is a manually
-- invoked sync script rather than the request path. For the minute or two
-- between this landing and the deploy going green there is nothing writing to
-- either column, and NULL already means "not scanned".

-- ---------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------
--
-- NULL like every other row here, so on the day this is applied every reader
-- falls through to the code default and behaviour is byte-identical to the
-- moment before.
--
-- The code default is `enforce`, which IS a behaviour change relative to
-- yesterday, and it is the same deliberate departure from 15.2.2 that 0118
-- made: that rule is for wiring a config key to behaviour that already ran,
-- and this is a new control. A security control that ships off is
-- `client.money` gating nothing for two days. What makes ON safe here is
-- measurement and nothing else — the only rule that fires on 127 KB of real
-- SOPs fires once, on a real password, and the ten rules together produce zero
-- false positives on the corpus (`pii-measure.mjs` section 3 re-derives that on
-- every run instead of trusting this comment).
--
-- `is_security = true`: switching it to `off` removes the only thing standing
-- between a pasted password and every reader of the knowledge base.
insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('BRAIN_PII_SCAN', null, 'enum', array['enforce', 'flag', 'off'], 'access',
   'Knowledge PII scan',
   'enforce (default): on ingestion, a credential found in a document is replaced with a placeholder before the row is written and the sync run fails loudly so somebody rotates it; personal identifiers (NRIC/FIN, payment card, an anchored phone number, a Singapore address) are recorded on the row but never altered. flag: scan and record, change nothing and fail nothing — run this for a week if a rule ever starts firing on real SOP text. off: no scanning, the rollback lever. An unrecognised value reads as enforce, never as off.',
   true, 26)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Somewhere for a verdict to survive
-- ---------------------------------------------------------------------------
--
-- NULL MEANS NOT SCANNED AND MUST NEVER BE FOLDED INTO `clean`. All 16 existing
-- rows are null, and a report that counted them as clean would state that 127 KB
-- of documents passed a scan that did not exist when they were written — which
-- is precisely the claim that would keep the UptimeRobot password comfortable.
-- Same rule as unrated feedback never becoming neutral, as a zero-row tool
-- result never reading as success, and as 0118's own unchecked count.
-- `scripts/pii-report.mjs` prints the unscanned count on its own line, always.
--
-- THE COMPOUND SHAPE IS `routing_label`'s AND `guard_verdict`'s, on purpose:
--
--     clean
--     redacted:credential-assignment
--     flagged:nric-fin,phone-contact
--     redacted:credential-assignment;flagged:address-sg
--     found:credential-assignment                  <- mode was 'flag': detected,
--                                                     NOT removed. A different
--                                                     word because it is a
--                                                     different claim.
--
-- Rule keys, comma-separated within a family, families separated by ';'.
-- One column with a documented separator beats a second column that is null
-- 99% of the time.
alter table public.knowledge_documents
  add column if not exists pii_verdict text,
  add column if not exists pii_scanned_at timestamptz;

comment on column public.knowledge_documents.pii_verdict is
  'ROADMAP 16.B.2. What lib/brain/pii-scan.ts made of this document at ingest. NULL = NOT SCANNED (the row predates the scan, or BRAIN_PII_SCAN was off) and must NOT be read as clean. Otherwise ''clean'', or ''redacted:<rules>'' (secrets found AND removed from content), ''found:<rules>'' (secrets found, mode was flag, content UNCHANGED), ''flagged:<rules>'' (personal identifiers recorded, never altered), or the two joined by '';''. RULE KEYS ONLY — the matched span is never stored, because storing it would make this column a second copy of the credential. Compound shape mirrors routing_label and ai_conversations.guard_verdict.';

comment on column public.knowledge_documents.pii_scanned_at is
  'When the PII scan last ran over this row. Distinct from source_synced_at (when Lark was last read) and from updated_at (when anything changed), for the same reason those two are distinct: it answers "has this document been looked at by the CURRENT rules?", which is the question after a rule is added.';

-- Partial, because the interesting rows are a rounding error of the table and
-- always will be if ingestion is doing its job. The predicate matches
-- `scripts/pii-report.mjs`'s query exactly; a broader index would not be used.
create index if not exists idx_knowledge_documents_pii_flagged
  on public.knowledge_documents (updated_at desc)
  where pii_verdict is not null and pii_verdict <> 'clean';
