-- 0126 — §16.B.10. Scoped retrieval: the scope goes on the QUERY, not only on
-- the agent.
--
-- ── WHAT WAS TRUE BEFORE THIS ───────────────────────────────────────────────
--
-- 0123 gave `knowledge_documents` an owner (`department_key`), a publication
-- (`shared_at`), and ONE definition of who may see a department-owned row
-- (`department_row_visible`). It said so plainly in its own header: *"What this
-- does NOT do … `search_knowledge()` is unchanged."*
--
-- So on 2026-08-24 the column existed and nothing read it. That is the exact
-- shape this repo has paid for three times — `client.money` gating nothing for
-- two days, `role_assistants` rendering as though it meant something for weeks,
-- `model_providers.status` selectable while switched off. A column that records
-- a department while every query ignores it is the defect, not the fix.
--
-- ── MEASURED FIRST, ON v2, 2026-08-24 (npm run retrieval:measure) ───────────
--
--   knowledge_documents        16 live, 0 soft-deleted
--     by source                lark_wiki 15 · manual 1
--     by owner                 maintenance 15 · (unowned) 1
--     by publication           published 16 · private 0
--   departments                 1 (maintenance)
--   employee_departments        8 rows, all maintenance, all role_backfill
--   employees                 126 active; 121 hold the `knowledge` capability
--   connections                 6: five `company`, one `department` (lark_wiki)
--
-- **EVERY DOCUMENT IS PUBLISHED, SO EVERY DOCUMENT IS VISIBLE TO EVERYBODY
-- TODAY, AND THIS MIGRATION CHANGES NOTHING FOR ANYONE ON THE DAY IT LANDS.**
-- That is deliberate — 0108 and 0117 landed the same way — and it is also the
-- condition under which a fail-closed control can be completely inert without
-- anybody noticing. Which is why "the corpus is all one department, so the
-- filter is proven" is NOT a claim this migration makes: `retrieval-probe.mjs`
-- constructs the private state over REAL rows inside a rolled-back transaction
-- and shows the refusal with real employee ids, and `evals/retrieval-scope.mjs`
-- reports the two-real-departments case as NOT EXERCISED rather than as a pass.
--
-- ── THE DECISION: A PARAMETER, NOT A SECOND FUNCTION ────────────────────────
--
-- `search_knowledge()` has three callers — `lib/brain/tools.ts` (MIRA's
-- `knowledge_search`), `app/api/knowledge/retrieval/route.ts` (Dify's External
-- Knowledge API) and `app/api/admin/knowledge/route.ts` (the console test box).
-- 0022's own header says why there is one function: *"two callers ranking the
-- same corpus differently is how one question starts getting two answers
-- depending on which door it came in through."*
--
-- The same argument applies to scope, and it decides the shape:
--
--   * NOT a `search_knowledge_scoped()` beside the old one. Two functions is
--     two policies, and the unscoped one would stay the easy one to call.
--   * NOT a filter in each caller. Three copies, and the fourth caller — the
--     one written next year — has none.
--   * The filter goes INSIDE the one function, so **a caller that forgets to
--     scope cannot retrieve an out-of-scope document.** Forgetting narrows the
--     result; it can never widen it.
--
-- The 2-arg function is DROPPED rather than left beside a 3-arg overload.
-- `create or replace` with an extra defaulted parameter creates a SECOND
-- function, and PostgREST would have gone on resolving the existing two-key
-- payloads to the old, unscoped one — a migration that reads as applied and
-- changes nothing. The DO block at the end asserts exactly one remains.
--
-- ── THE ARGUMENT IS AN IDENTITY, NOT A DEPARTMENT LIST ──────────────────────
--
-- `p_employee_id`, and the function resolves the departments itself through
-- `employee_department_keys()`. A `text[]` of departments would let any caller
-- assert membership it does not have, which is a permission parameter supplied
-- by the thing being permitted. Passing the person and resolving server-side is
-- the same call `department_row_visible(p_employee_id, …)` already made.
--
-- ── AND NO SERVICE-TOKEN EXEMPTION. THIS ONE IS A SCAR, NOT A PREFERENCE ────
--
-- There is deliberately no "trusted caller sees everything" argument. CLAUDE.md
-- records why: `resolveIdentity()` exempted any request carrying a valid
-- service token, the Lark webhook is trusted infrastructure and carries one, so
-- **every Lark question skipped the whitelist entirely** and flipping the flag
-- would have changed nothing while looking like it had. A service token attests
-- *where a request came from*, not *that it is on nobody's behalf*. All three
-- callers here hold the service role. If holding it widened the scope, the
-- scope would be decorative for all three.
--
-- ── THE DEFAULT FOR A CALLER WITH NO IDENTITY: PUBLISHED ONLY ───────────────
--
-- `p_employee_id default null`. NULL is not "no filtering"; it is *nobody*, and
-- nobody is in no department, so `department_row_visible` returns true only for
-- rows that were explicitly published company-wide. Three reasons, in the order
-- they mattered:
--
--   1. **It is the strict path, which is this repo's standing direction for an
--      unrecognised value.** `isExternalDomain()` is an allowlist so a new
--      vendor domain gets nothing rather than Staff; `dm_policy:
--      "everyone_please"` reads as `allowlist`, not as `open`; a tool with no
--      `tool_sources` row is refused rather than unbounded (0117). Absence has
--      to be a refusal or every future caller ships unbounded by default.
--   2. **Dify has no asker to name.** `POST /api/knowledge/retrieval` is
--      authenticated by a shared API key and carries no person at all. Under
--      any other default, wiring a second Dify app would be a company-wide
--      publication nobody recorded.
--   3. **Forgetting must cost a MISS, never a LEAK.** A caller that omits the
--      identity loses private documents it should have seen; that surfaces as
--      "MIRA can't find the new SOP" and gets fixed. The opposite default
--      surfaces as nothing at all.
--
-- The cost of that choice is stated rather than hidden: until the three callers
-- pass an identity (see "WHAT THIS DOES NOT DO"), a private document is
-- invisible to *everyone*, Maintenance included. Today that set is empty.
--
-- ── THE FILTER IS INSIDE **BOTH** PASSES, AND THAT IS NOT TIDINESS ──────────
--
-- 0023 added a relaxation: try the strict AND of every term, and fall back to
-- an OR **only when the strict pass matched nothing**. Filtering visibility at
-- the END — after `hits`, or in the final select — breaks that in a way that
-- looks like a retrieval bug six weeks later:
--
--   a Sales question strictly matches ONE document, a private Maintenance SOP
--   → `strict_hits` is non-empty → the relaxation is skipped
--   → the private row is then filtered out
--   → the asker gets ZERO results, and the loosely-matching document they were
--     entitled to see is never even considered.
--
-- **A document you may not see would suppress the fallback that would have
-- found one you may.** With the predicate inside `strict_hits`, "the strict
-- pass found nothing" means "nothing *you may see*", which is the only reading
-- that makes the relaxation mean what 0023 says it means.
--
-- The same placement is what makes an out-of-scope document genuinely ABSENT
-- rather than merely ranked lower: it never enters `hits`, so it cannot consume
-- one of the `match_count` slots either. A top-5 that quietly returns two rows
-- because three were filtered afterwards is a different bug wearing the same
-- clothes.
--
-- ── COST, MEASURED RATHER THAN ASSUMED ──────────────────────────────────────
--
-- `department_row_visible()` is SECURITY DEFINER and is called per candidate
-- row, which is the expensive-looking choice and is taken deliberately: the
-- alternative — resolving the department set once into an array and comparing
-- inline — is a SECOND copy of the policy, and 0123 created that function
-- precisely so 16.B.10 *"adds a call and not a second copy"*. Measured on live
-- v2 against an empty round trip on the same warm connection (see
-- `npm run retrieval:probe`): the unscoped function costs ~13ms of work and the
-- scoped one adds single-digit milliseconds against a 28.4s median answer. The
-- predicate only sees rows that already survived the GIN index, so it scales
-- with the MATCH set, not the corpus.
--
-- ── WHAT THIS DOES **NOT** DO, SAID PLAINLY ─────────────────────────────────
--
-- 1. **No caller passes an identity yet.** The enforcement below fires for all
--    three today (they get the published-only floor), but the WIDENING half is
--    one line in each of three files this lane may not edit:
--
--      lib/brain/tools.ts            knowledge_search → pass the asker's id
--      app/api/admin/knowledge       test_search → session.identity.employee.id
--      app/api/knowledge/retrieval   stays null, deliberately — Dify has no asker
--
--    `lib/brain/retrieval-scope.ts` exists so those become an import and an
--    argument rather than three hand-written RPC payloads that can drift.
--
-- 2. **It does not close the RLS hole underneath it, and there is one.**
--    Measured: `knowledge_documents` has RLS enabled with exactly one policy,
--    `knowledge_documents_read_authenticated … for select to authenticated
--    using (true)`. So any signed-in staff session can select every document
--    directly with the key in the browser bundle, scope or no scope. That is
--    0004's policy and predates this item; narrowing it is a separate change
--    with its own blast radius. **Named here so it is a known hole rather than
--    an assumed absence** — the revoke below stops the FUNCTION being a second
--    door, it does not board up the first.
--
-- 3. **A hand-written console document is now invisible until somebody
--    publishes it.** `source = 'manual'` has no connection to inherit from, so
--    0123's trigger leaves `department_key` null, and `shared_at` is null until
--    a person acts — which under `department_row_visible` is FALSE for
--    everybody, the super admin included (verified live, not reasoned about).
--    The one such row today was published by 0123's backfill. The next one will
--    not be, and `npm run retrieval:measure` prints it as UNREACHABLE so the
--    state is loud rather than silent. The fix is an owner + Publish control on
--    /admin/knowledge, which is 16.F.3's surface, not this migration's.
--
-- 4. **No `notify pgrst`.** Checked rather than copied from a habit: this
--    project carries Supabase's `pgrst_ddl_watch` / `pgrst_drop_watch` event
--    triggers, so PostgREST reloads its schema cache on the drop and the create
--    by itself. A signature change is exactly the case where that matters.

-- ---------------------------------------------------------------------------
-- 1. The old signature goes. It is not left as an overload.
-- ---------------------------------------------------------------------------
drop function if exists public.search_knowledge(text, int);

-- ---------------------------------------------------------------------------
-- 2. The one ranking path, now carrying its scope
-- ---------------------------------------------------------------------------
--
-- Body is 0062's verbatim — which is 0024's verbatim plus the deletion filter —
-- with `department_row_visible()` added to both passes and nothing else
-- touched. The negation guard, the loose fallback and the 50-row ceiling each
-- exist for a reason recorded in their own migration, and rewriting them while
-- adding a filter is how one quietly disappears.
--
-- `search_query` and `match_count` keep their names, ugly beside `p_employee_id`
-- and non-negotiable: PostgREST resolves by ARGUMENT NAME, so renaming either
-- would break all three callers at once for a naming convention.
create or replace function public.search_knowledge(
  search_query  text,
  match_count   int  default 5,
  -- The person the search is FOR. NULL means nobody, which means the published
  -- corpus and nothing else. It is never a department list: a caller may not
  -- assert the membership it is being checked for.
  p_employee_id uuid default null
)
  returns table (
    document_id uuid,
    title       text,
    doc_type    text,
    source      text,
    source_url  text,
    tags        text[],
    content     text,
    score       real
  )
  language sql
  stable
  security invoker
  set search_path = public
as $$
  with q as (
    select
      websearch_to_tsquery('english', coalesce(search_query, '')) as strict_q,
      nullif(
        replace(plainto_tsquery('english', coalesce(search_query, ''))::text, '&', '|'),
        ''
      )::tsquery as loose_q
  ),
  strict_hits as (
    select d.id, ts_rank_cd(d.search_vector, q.strict_q, 32) as score
    from knowledge_documents d, q
    where q.strict_q::text <> ''
      and d.deleted_at is null
      -- Rows first, fields second (16.B.14.2). ONE definition, 0123's, called
      -- rather than restated.
      and public.department_row_visible(p_employee_id, d.department_key, d.shared_at)
      and d.search_vector @@ q.strict_q
  ),
  hits as (
    select id, score from strict_hits
    union all
    select d.id, ts_rank_cd(d.search_vector, q.loose_q, 32)
    from knowledge_documents d, q
    -- Reads "no VISIBLE strict match", because the predicate above is inside
    -- strict_hits. Filtering after this point would let a document the asker
    -- may not see suppress the relaxation — see the header.
    where not exists (select 1 from strict_hits)
      and q.loose_q is not null
      -- '!' is tsquery's NOT. Its presence means the empty strict result was
      -- the user's intent, so there is nothing to recover.
      and position('!' in q.strict_q::text) = 0
      and d.deleted_at is null
      and public.department_row_visible(p_employee_id, d.department_key, d.shared_at)
      and d.search_vector @@ q.loose_q
  )
  select
    d.id,
    d.title,
    d.doc_type,
    d.source,
    d.source_url,
    d.tags,
    d.content,
    h.score
  from hits h
  join knowledge_documents d on d.id = h.id
  order by h.score desc, d.updated_at desc
  limit least(greatest(coalesce(match_count, 5), 1), 50);
$$;

comment on function public.search_knowledge(text, int, uuid) is
  '16.B.10. The single ranked retrieval path for MIRA''s knowledge_search tool, Dify''s external retrieval endpoint and the console test box — now carrying its scope, so a caller that forgets to filter gets a NARROWER result and never a wider one. p_employee_id is a PERSON, never a department list; NULL means nobody and yields only documents published company-wide. Visibility is department_row_visible() (0123), called inside BOTH the strict and the loose pass so an out-of-scope document is absent rather than ranked lower AND cannot suppress 0023''s relaxation. Excludes soft-deleted rows (0062), keeps 0024''s negation guard, clamps match_count to 1..50.';

-- ---------------------------------------------------------------------------
-- 3. Grants — service_role only, and this is a real narrowing
-- ---------------------------------------------------------------------------
--
-- The old function was executable by PUBLIC, `anon` and `authenticated`
-- (measured: `{=X/postgres,postgres=X,anon=X,authenticated=X,service_role=X}`)
-- because Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE on every new
-- function in `public` to those roles BY NAME — the trap 0116 and 0120 were
-- written for, and the reason `npm run check:anon-execute` exists.
--
-- With a scope parameter that hole changes character: a signed-in browser
-- session could not merely read the corpus, it could **name somebody else** and
-- read theirs. So the narrowing is part of this item and not housekeeping.
--
-- Nothing is broken by it. All three callers use `supabaseService()`; the admin
-- console reaches the function through `/api/admin/knowledge`, never through
-- the browser client. And `department_row_visible()` is already service_role
-- only (0123), so an `authenticated` call would have failed inside the function
-- anyway — with a confusing inner error instead of a clear one.
revoke all on function public.search_knowledge(text, int, uuid) from public;
revoke all on function public.search_knowledge(text, int, uuid) from anon;
revoke all on function public.search_knowledge(text, int, uuid) from authenticated;
grant execute on function public.search_knowledge(text, int, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Assert what the migration is actually FOR, in the migration
-- ---------------------------------------------------------------------------
--
-- Two ways this change can land and look applied while doing nothing, both
-- checked here rather than left to a reader:
--
--   * a leftover 2-arg overload, which PostgREST would keep resolving the
--     existing payloads to — the unscoped door still open beside the scoped one;
--   * the scope arriving as a no-op because `department_row_visible` is not
--     actually referenced by the body.
--
-- A migration that cannot fail is a migration nobody can trust.
do $$
declare
  n_overloads int;
  body        text;
begin
  select count(*) into n_overloads
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'search_knowledge';
  if n_overloads <> 1 then
    raise exception
      '0126: expected exactly one search_knowledge, found %. An unscoped overload beside the scoped one is the whole failure this item exists to prevent.',
      n_overloads;
  end if;

  select p.prosrc into body
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'search_knowledge';
  if position('department_row_visible' in body) = 0 then
    raise exception
      '0126: search_knowledge does not call department_row_visible. The column would be decorative, which is the defect, not the fix.';
  end if;

  -- Both passes, not one. Filtering only the strict pass leaves the OR
  -- fallback unscoped, and the fallback is the branch that fires for exactly
  -- the natural-language questions staff actually ask.
  if (length(body) - length(replace(body, 'department_row_visible', ''))) / length('department_row_visible') < 2 then
    raise exception
      '0126: department_row_visible appears fewer than twice — the loose relaxation pass is unscoped.';
  end if;
end $$;
