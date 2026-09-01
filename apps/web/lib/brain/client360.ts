import type { SupabaseClient } from "@supabase/supabase-js";
import { hoursTracking, hoursCaveat } from "./hours-tracking.ts";
// `./redact.ts` with the extension and no path alias: this module is loaded by
// raw Node from evals/, and one aliased import here broke eval:money for two
// commits while typecheck, lint and build all passed.
import { coveredTotal } from "./redact.ts";
import { getRowScope, applyRowScope } from "./row-scope.ts";
import { findCrossSourceConflict } from "./cross-source.ts";

/**
 * The "client 360" read — everything hanging off one client in one call.
 * Shared by GET /api/brain/client/:id and the client_360 tool the reasoner
 * calls, so there's exactly one place that knows the query shape.
 */
/** Today in Singapore — the business's own calendar, not the server's. */
function todaySgt(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date());
}

/**
 * Is this contract period current, finished, or not started yet?
 *
 * ISO date strings compare correctly as strings, so no Date objects are
 * involved — the same discipline that fixed the off-by-one where every
 * expiry landed a day early.
 */
function contractStatus(startDate: string | null, endDate: string | null) {
  const today = todaySgt();
  if (!endDate) return { contract_status: "unknown" as const, days_until_end: null };
  const days = Math.round(
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
  );
  if (endDate < today) return { contract_status: "expired" as const, days_until_end: days };
  if (startDate && startDate > today) return { contract_status: "not started" as const, days_until_end: days };
  return { contract_status: "active" as const, days_until_end: days };
}

/**
 * 16.B.14 — row-level ABAC, additive and optional. Omitted (every caller
 * before this item, and GET /api/brain/client/:id today) means unscoped,
 * unchanged from before this parameter existed.
 */
export interface Client360Scope {
  /** The person this record is being loaded FOR. Null/undefined = unscoped. */
  employeeId?: string | null;
}

export async function getClient360(supabase: SupabaseClient, id: string, scope?: Client360Scope) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  // Non-uuid falls back to an exact (case-insensitive) name match. It used
  // to look up `laravel_client_id`, which could never match anything —
  // Laravel has no clients table and no client id to sync, so that column
  // was always null and was dropped in migration 0010. A name match is at
  // least reachable; for anything fuzzier the caller should use
  // search_clients first and pass back a real uuid.
  const { data: client, error: clientError } = isUuid
    ? await supabase.from("clients").select("*").eq("id", id).maybeSingle()
    : await supabase.from("clients").select("*").ilike("name", id).limit(1).maybeSingle();

  if (clientError) throw new Error(clientError.message);
  if (!client) return null;

  // 16.B.14 — resolved BEFORE the parallel fetch below because the
  // maintenance_plans query itself needs the rule to build its filter, not
  // merely to check afterwards. No round trip when scope?.employeeId is
  // unset (every caller before this item): getRowScope short-circuits.
  const { rules: pmRowScope, error: pmRowScopeError } = await getRowScope(supabase, {
    employeeId: scope?.employeeId ?? null,
    capabilityKey: "client.records",
    tableName: "maintenance_plans",
  });
  if (pmRowScopeError) {
    // Fails toward UNSCOPED, not toward blocking the whole client record —
    // see migration 0132's header on why absence/failure here defers to the
    // pre-16.B.14 behaviour rather than refusing. Logged so a real failure is
    // visible rather than silently indistinguishable from "no rule applies".
    console.error("[row-scope] employee_row_scope failed, continuing unscoped", pmRowScopeError);
  }

  const [
    { data: contacts },
    { data: websites },
    { data: maintenancePlans },
    { data: tickets },
  ] = await Promise.all([
    supabase.from("contacts").select("*").eq("client_id", client.id),
    supabase.from("websites").select("*").eq("client_id", client.id),
    // Embed maintenance_types so the plan's type name is resolved through
    // the FK (laravel_type_id) rather than read from the denormalized
    // plan_type text. Both are kept in step by the sync, but only the
    // lookup is authoritative: if Laravel renames a type, any plan row that
    // isn't re-upserted on the next run keeps a stale plan_type string,
    // while the join always returns the current title. sync-verify.mjs
    // check 4 fails loudly if the two ever disagree.
    //
    // applyRowScope is a no-op (returns the query unchanged) when pmRowScope
    // is empty, which is every caller today and every role but a
    // project_manager-scoped one tomorrow — see row-scope.ts and 0132.
    applyRowScope(
      supabase
        .from("maintenance_plans")
        .select("*, maintenance_types(id, title, is_paid_service_credit)")
        .eq("client_id", client.id),
      pmRowScope
    ),
    supabase
      .from("tickets")
      .select("*")
      .eq("client_id", client.id)
      // 16.0.7.2.2. Human only. 40% of the table is automated mail, and the five
      // most recent tickets for a monitored client were five copies of
      // "Monitor is UP" — a recent-activity list that showed no activity.
      .eq("source_class", "human")
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  const [{ data: coverage }, { data: projectTypes }, { data: hostingTypes }] = await Promise.all([
    // 0163/0164. Almost always exactly this client's own service_lines rows
    // — v_service_line_coverage only differs when a real purchase is shared
    // across several domains belonging to DIFFERENT clients (domain_linked
    // holding more than one), which a plain `.eq("client_id", ...)` fetch
    // silently misses, as it did live for Tipex's real, active hosting
    // (linked only to the shared line's OTHER client, "Hanwell") until this
    // was found and fixed via a website_360 report of the same gap.
    supabase.from("v_service_line_coverage").select("line_id").eq("client_id", client.id),
    // Fetched separately rather than embedded: there is deliberately no FK
    // from maintenance_plans.project_type_raw to project_types (see
    // migration 0013 — the lookup isn't synced from Laravel, so an FK would
    // let an unexpected new Laravel value break the sync), and PostgREST
    // can only auto-embed across a real FK. Seven rows, so the extra round
    // trip costs nothing.
    supabase.from("project_types").select("id, title"),
    supabase.from("hosting_types").select("id, title, provider, is_verz_hosting"),
  ]);
  const projectTypeById = new Map((projectTypes ?? []).map((t) => [t.id, t.title]));
  const hostingTypeById = new Map((hostingTypes ?? []).map((t) => [t.id, t]));

  // 0163/0164 — the covered lines' actual rows, fetched once the coverage
  // mapping (above) is known. No source_deleted_at filter here, matching
  // this function's own pre-0163 behaviour: the live/removed split below is
  // exactly where that has always happened, and v_service_line_coverage
  // (0164) surfaces a soft-deleted line's coverage row unconditionally so
  // this history is not silently lost.
  const coverageLineIds = (coverage ?? []).map((c) => c.line_id);
  const { data: serviceLines } = coverageLineIds.length
    ? await supabase.from("service_lines").select("*").in("id", coverageLineIds).order("expires_at", { ascending: true })
    : { data: [] as never[] };

  /**
   * ── HOW MANY DAYS UNTIL IT EXPIRES, SUPPLIED RATHER THAN LEFT TO THE MODEL ──
   *
   * FOUND BY THE REGRESSION CORPUS ON ITS FIRST REAL RUN (R42, 2026-09-01).
   * "When does Tan Wei Auto's domain expire?" asked twice, same data, minutes
   * apart, produced the same two dates and TWO DIFFERENT DAY COUNTS for one of
   * them: "350 days" and "486 days" for 2027-07-28. From that day the true
   * figure is 330. Both answers were wrong, one by 47%.
   *
   * The cause is a gap, not a hallucination. `expiring_services` reads
   * `v_service_expiry` and gets `days_until_expiry` handed to it. This
   * function reads the raw `service_lines` table, which has no such column —
   * it is computed in the view — so the model received a date and no day
   * count, and did the arithmetic itself. Date arithmetic across a year
   * boundary is exactly the thing a language model should never be asked for,
   * and nothing in the answer marks the number as derived rather than read.
   *
   * READ FROM THE VIEW, NOT RECOMPUTED HERE. The expression is
   * `expires_at - (now() at time zone 'Asia/Singapore')::date` (0025), and the
   * timezone half of that is load-bearing: `current_date` is the SESSION's
   * date and Supabase's session is UTC, so for the eight hours between
   * Singapore midnight and 08:00 SGT a JS twin would be one day out. This
   * repository already keeps one hand-maintained JS/SQL twin
   * (`canonical_domain`) and it needs a dedicated parity check to stay honest;
   * a second query is cheaper than a second implementation.
   *
   * A line absent from the view is one deleted at source (0067 excludes them),
   * and it correctly gets no day count — "expired 400 days ago" about a record
   * that no longer exists is not a useful sentence.
   */
  const { data: expiryRows } = coverageLineIds.length
    ? await supabase.from("v_service_expiry").select("id, days_until_expiry").in("id", coverageLineIds)
    : { data: [] as never[] };
  const daysById = new Map(
    (expiryRows ?? []).map((r) => [r.id as string, r.days_until_expiry as number | null])
  );
  for (const line of serviceLines ?? []) {
    const d = daysById.get((line as { id: string }).id);
    if (d != null) (line as Record<string, unknown>).days_until_expiry = d;
  }

  // Lines deleted in Lark are split out, not filtered away (migration 0067).
  //
  // v_service_expiry excludes them outright, which is right for the digest
  // and for expiring_services — those answer "what needs renewing", and a
  // line that no longer exists at source does not. This function is the
  // other kind of read: somebody, or MIRA on their behalf, is looking at one
  // client and asking what Verz has done for them. "This hosting line was
  // removed from the renewals Base on 12 Aug" is part of that answer, and
  // dropping it silently would be the collapse of history CP0 forbids.
  //
  // So they stay, under a key that cannot be mistaken for a live one. The
  // renewal buckets below — domains / hosting / ssl / cdn, and the counts in
  // the summary — are built from live lines only, because those are what the
  // reasoner treats as things to chase.
  const allLines = serviceLines ?? [];
  const lines = allLines.filter((l) => !l.source_deleted_at);
  const removedLines = allLines.filter((l) => l.source_deleted_at);
  const byType = (t: string) => lines.filter((l) => l.line_type === t);

  // Resolve plan_type from the joined lookup, falling back to the
  // denormalized column only when a plan has no laravel_type_id at all
  // (the seed fixture). The embedded object itself is dropped from the
  // response — callers get one authoritative plan_type string, not two
  // fields that could disagree.
  const plans = (maintenancePlans ?? []).map((plan) => {
    const { maintenance_types: type, ...rest } = plan as typeof plan & {
      maintenance_types?: { id: number; title: string; is_paid_service_credit?: boolean } | null;
    };
    return {
      ...rest,
      plan_type: type?.title ?? rest.plan_type,
      // Man-hours ARE service credits at Verz, and the same number means two
      // different things depending on what bought it: hours on a Service
      // Credits record were PAID for, hours inside a maintenance package come
      // FREE with it. Stated per record so the reasoner never has to infer it
      // from the plan name, and never quotes a balance without saying which
      // kind it is — "12 hours left" is a drawdown in one case and an upsell
      // that already happened in the other.
      credit_type: type ? (type.is_paid_service_credit ? "paid" : "free") : null,
      // Readable labels alongside the raw ints, so the reasoner can say
      // "Shopify" and "Business 40 (GCE)" rather than "3" and "4".
      project_type: rest.project_type_raw != null ? projectTypeById.get(rest.project_type_raw) ?? null : null,
      hosting_type: rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.title ?? null : null,
      hosting_provider: rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.provider ?? null : null,
      // Several hosting values mean "we do NOT host this" — Client's Own
      // Hosting, Not Available, No Hosting Records. Surfacing that as a
      // boolean stops the reasoner reading those as a hosting plan Verz
      // needs to renew.
      hosted_by_verz:
        rest.hosting_type_raw != null ? hostingTypeById.get(rest.hosting_type_raw)?.is_verz_hosting ?? null : null,
      // Whether THIS contract period is live, stated outright.
      //
      // Laravel keeps one row per renewal year, so a long-standing client
      // has several rows of which usually exactly one is current. Left as
      // bare dates, an answer lists five contracts and leaves the reader to
      // work out which one actually applies — Rupash asked for the status
      // and the expiry date to be said explicitly. Computed here rather
      // than left to the model so it cannot be got wrong.
      ...contractStatus(rest.start_date, rest.end_date),
    };
  });

  /**
   * THE SAME DATA, GROUPED BY THE THING ALL THREE SOURCES ACTUALLY ATTACH IT TO.
   *
   * Laravel hangs maintenance off `project_url`, Lark hangs hosting and SSL off
   * the domain line, Freshdesk tickets are about a domain. This function
   * returned six FLAT lists — websites, domains, hosting, ssl, cdn, plans,
   * tickets — and left the reader to do that join in their head. For a client
   * with one site that is merely verbose; for the 178 clients holding more than
   * one it is the difference between an answer and a pile of records. Yamato
   * Singapore is maintained on its main site and infrastructure-only on three
   * subdomains, and no flat list says so.
   *
   * ADDITIVE, NOT A REPLACEMENT. The flat keys stay exactly as they were:
   * MIRA's system prompt, the eval suite and `GET /api/brain/client/:id`
   * callers all read them, and quietly reshaping a response every consumer
   * depends on is how one screen starts disagreeing with another. This is a
   * second view of the same rows.
   *
   * NO EXTRA QUERIES FOR THE JOIN ITSELF — it is a regroup of what was already
   * fetched, so the cost is one status lookup, not N.
   *
   * Money redaction needs nothing added for this. `redact.ts` walks the whole
   * structure rather than naming keys, precisely because the old key-list
   * version leaked prices through the `byType` buckets while claiming to have
   * removed them. Anything nested here is covered because it exists.
   */
  // ERROR CHECKED (13.6.5). Null here empties `statusByWebsite`, and every
  // site then renders with no status at all — indistinguishable from a client
  // whose sites genuinely have none.
  const { data: siteStatuses, error: siteStatusError } = await supabase
    .from("v_website_status")
    .select("website_id, site_status, latest_plan_end, latest_line_expiry")
    .eq("client_id", client.id);
  if (siteStatusError) {
    throw new Error(`client_360: could not read v_website_status — ${siteStatusError.message}`);
  }
  const statusByWebsite = new Map((siteStatuses ?? []).map((s) => [s.website_id, s]));

  // Every ticket for this client, not the 5 most recent: a per-site count from
  // a 5-row sample would be wrong, and wrong quietly. Only three columns, and
  // capped.
  //
  // 16.0.7.2.2 — HUMAN ONLY, and that also repaired the cap. The comment here
  // used to read "the busiest client here has well under 1000", which stopped
  // being true without anyone noticing: one client held 4,506 tickets, 4,493 of
  // them uptime alerts, so limit(1000) was silently truncating and every
  // per-site count for that client was wrong. Filtering to human takes it to
  // 13. The cap is now honest again rather than merely present.
  const { data: ticketIndex } = await supabase
    .from("tickets")
    .select("id, website_id, status, subject, created_at")
    .eq("client_id", client.id)
    .eq("source_class", "human")
    .order("created_at", { ascending: false })
    .limit(1000);
  const OPEN = new Set(["open", "pending"]);

  const sites = (websites ?? []).map((w) => {
    const siteLines = lines.filter((l) => l.website_id === w.id);
    const sitePlans = plans.filter((p) => p.website_id === w.id);
    const siteTickets = (ticketIndex ?? []).filter((t) => t.website_id === w.id);
    const st = statusByWebsite.get(w.id);
    return {
      website_id: w.id,
      domain: w.domain,
      primary_url: w.primary_url,
      // 'maintained' | 'infrastructure' | 'lapsed' | 'no_dated_records',
      // derived per site by v_website_status (0070) rather than inherited from
      // the client, because a client can hold one live domain and one lapsed.
      site_status: st?.site_status ?? "no_dated_records",
      maintenance: sitePlans,
      domains: siteLines.filter((l) => l.line_type === "domain"),
      hosting: siteLines.filter((l) => l.line_type === "hosting"),
      ssl: siteLines.filter((l) => l.line_type === "ssl"),
      cdn: siteLines.filter((l) => l.line_type === "cdn"),
      other_lines: siteLines.filter((l) => !["domain", "hosting", "ssl", "cdn"].includes(l.line_type)),
      tickets_total: siteTickets.length,
      tickets_open: siteTickets.filter((t) => OPEN.has(String(t.status ?? "").toLowerCase())).length,
      recent_tickets: siteTickets.slice(0, 3).map((t) => ({ id: t.id, subject: t.subject, status: t.status, created_at: t.created_at })),
    };
  });

  /**
   * What belongs to the COMPANY rather than to any one of its sites.
   *
   * Not a leftovers bin — it is a real category and it must not be dropped.
   * 25% of service lines on multi-site clients carry no `website_id`, and they
   * are overwhelmingly the company-header rows whose description is the firm's
   * own name. An intranet or mobile-app engagement has no domain by nature
   * (see `no_website_reason` below), and 31% of tickets never resolved to a
   * specific site. Hiding any of that inside a site would assert a link the
   * data does not make; omitting it would lose records entirely.
   */
  const unattributed = {
    maintenance: plans.filter((p) => !p.website_id),
    service_lines: lines.filter((l) => !l.website_id),
    tickets_total: (ticketIndex ?? []).filter((t) => !t.website_id).length,
  };

  /**
   * The rest of the group, when one real company is deliberately several rows.
   *
   * ESR is four client records; NUS departments, Kumon's country sites, Terumo
   * and Verz Design/Verz Consulting are the same shape. Rupash has ruled twice
   * that these stay SEPARATE ("NUS are also sepeartes but they are sister
   * companies"; and on 2026-08-18, "Divorce Bureau and Yeo Law are two
   * different company... verzconsulting and verzdesign are sister companies").
   *
   * So this is a pointer, not a merge, and it is read-only here. Nothing infers
   * membership — `parent_account_id` (0070) is set by a human, because guessing
   * it from a shared brand word is exactly the CP9 mistake that had "Terumo
   * Indonesia" swallowing "Terumo 4 websites".
   *
   * Works from either end: a parent lists its children, a child names its
   * parent and its siblings. Someone landing on "ESR Funds Management" needs to
   * see the other three regardless of which row they arrived at.
   */
  /**
   * THE HONEST STATUS, AND THE REASON `clients.status` IS STRIPPED BELOW.
   *
   * Rupash, 2026-08-18: "even though your system says ACTIVE but are not having
   * active services/maintenance plan or domain hosting etc... the status in your
   * backend shouldn't be active for those." The console was fixed the same day.
   * MIRA was not, and MIRA is the surface that matters more: `client_360`
   * spreads the whole row, so it handed the reasoner `status: "active"` for a
   * client whose last contract lapsed years ago. Asked "is this an active
   * client", it had every reason to say yes.
   *
   * Measured: 2,031 of 3,493 clients — 58% — carry a stored status of 'active'
   * with nothing live at all. The syncs write it once at creation and nothing
   * revisits it, so the column has always meant "we created this row".
   *
   * `v_client_rollup.lifecycle` (0071/0072) derives it from live plans and
   * service lines on every read, and is the SAME value and vocabulary the
   * console shows — so the two surfaces cannot disagree about whether a client
   * is active, which is the failure this repo keeps re-learning.
   */
  // ERROR CHECKED (13.6.5). A swallowed error here returns null, and null
  // reads as "this client has no dated records" — a FACT about the client
  // rather than a failure to look. `lifecycle` is what the console and MIRA
  // both use to say whether a company is still a client, so a failed read
  // would quietly reclassify one.
  const { data: rollup, error: rollupError } = await supabase
    .from("v_client_rollup")
    .select("lifecycle, next_expiry, days_until_expiry, maintenance_plans, service_lines, websites")
    .eq("client_id", client.id)
    .maybeSingle();
  if (rollupError) {
    // Thrown rather than defaulted: getClient360 has one caller shape and its
    // route already turns a throw into a 500. Reporting a lifecycle derived
    // from nothing would be worse than reporting nothing.
    throw new Error(`client_360: could not read v_client_rollup — ${rollupError.message}`);
  }

  const groupParentId = client.parent_account_id ?? client.id;
  const { data: groupRows } = await supabase
    .from("clients")
    .select("id, name, status, parent_account_id")
    .or(`id.eq.${groupParentId},parent_account_id.eq.${groupParentId}`);
  const groupMembers = (groupRows ?? []).filter((g) => g.id !== client.id);

  // A stated summary rather than one the reader has to assemble.
  //
  // The raw arrays already contain all of this, but an answer built from
  // them alone tends to list five contracts and leave the reader to work
  // out which is current, and to name whichever contact appears first.
  // Rupash asked for the company, the contact, and which contract is live
  // with its expiry date to be said outright — so they are computed here.
  const activePlans = plans.filter((p) => p.contract_status === "active");
  const expiredPlans = plans.filter((p) => p.contract_status === "expired");
  const activeLines = lines.filter((l) => l.status === "Active");

  // The primary contact, preferring one that is flagged primary and has an
  // email; a contact with no way to reach them is a poor headline.
  //
  // VERZ STAFF ARE EXCLUDED FROM THE PICK, and this is the line that actually
  // caused the harm: 16 of the 21 Verz-staff contacts were is_primary, so this
  // headline named Verz's own salesman as the person to contact at the client.
  // Filtered from the candidate list rather than the flag being trusted —
  // is_primary is now false on all of them (0074), but a fallback that reaches
  // `(contacts)[0]` would still pick one on a client whose only rows are Verz's.
  const clientOwnContacts = (contacts ?? []).filter((c) => !c.is_verz_staff);
  const primaryContact =
    clientOwnContacts.find((c) => c.is_primary && c.email) ??
    clientOwnContacts.find((c) => c.email) ??
    clientOwnContacts[0] ??
    null;

  // Laravel's project_name is the COMPANY on most rows, while clients.name
  // is often a contact person — so offer both rather than pretending the
  // client record's name is necessarily the company.
  const companyNames = [...new Set(plans.map((p) => p.project_name).filter(Boolean))];

  const summary = {
    client_record_name: client.name,
    company_names_on_file: companyNames,
    primary_contact: primaryContact
      ? { name: primaryContact.full_name, email: primaryContact.email, phone: primaryContact.phone }
      : null,
    contact_count: (contacts ?? []).length,
    maintenance: {
      total_contracts: plans.length,
      active: activePlans.length,
      expired: expiredPlans.length,
      current_contract: activePlans.length
        ? activePlans
            .map((p) => ({
              plan_type: p.plan_type,
              project_name: p.project_name,
              ends_on: p.end_date,
              days_until_end: p.days_until_end,
              // man_hours, NOT total_man_hours — see migration 0026. The
              // latter is populated on 75 of 4,537 rows, so quoting it as the
              // contracted total produced answers like "5 hours left of 0".
              hours_contracted: p.man_hours,
              hours_used: p.used_man_hours,
              hours_remaining: p.bal_man_hours,
              // 16.0.8.3. The balance travels with a qualifier, because for 2,243
              // of 3,220 plans nothing was ever logged and the "remaining"
              // figure is just the untouched allowance. 1,973 of those have
              // ENDED — a finished contract has no hours remaining, whatever
              // the column says. Same instinct as credit_type: a number about
              // hours means different things depending on what sits beside it.
              ...(() => {
                const t = hoursTracking({
            used_man_hours: p.used_man_hours,
            start_date: p.start_date,
            end_date: p.end_date,
            // 16.0.8.5: without the balance the function cannot tell an untouched
            // allowance from an absence, and degrades to the weaker sentence.
            bal_man_hours: p.bal_man_hours,
            man_hours: p.man_hours,
          });
                const c = hoursCaveat(t);
                return c ? { hours_tracking: t, hours_caveat: c } : { hours_tracking: t };
              })(),
              // "paid" = service credits the client bought; "free" = credits
              // included in the maintenance package.
              credit_type: p.credit_type,
            }))
            .sort((a, b) => (a.days_until_end ?? 0) - (b.days_until_end ?? 0))
        : null,
    },
    services_with_verz: {
      domains: byType("domain").length,
      hosting: byType("hosting").length,
      ssl: byType("ssl").length,
      cdn: byType("cdn").length,
      active_renewal_lines: activeLines.length,
      next_expiry: activeLines
        .map((l) => l.expires_at)
        .filter(Boolean)
        .sort()[0] ?? null,
    },
    /**
     * WHAT VERZ HAS ON RECORD FOR THIS CLIENT IN MONEY — each figure welded to
     * the population it was computed over (roadmap 16.A.9).
     *
     * These are new. `client_360` used to return the priced rows and no total,
     * which sounds safer than returning a total and is not: something still has
     * to add them up, and that something was the model, over rows where 76% of
     * service lines and 94% of plans carry no figure at all. A model summing
     * the visible prices produces a confident total across a quarter of the
     * data with no denominator anywhere in the object to contradict it. Doing
     * the arithmetic HERE is what makes the denominator inseparable from it.
     *
     * ALWAYS PRESENT, even when every count is zero — unlike `group_members`,
     * `no_website_reason` and the rest, which are omitted when empty precisely
     * so nobody reads an empty key as a finding. This one is the opposite case:
     * an absent denominator is the defect, and a denominator that disappears
     * when it is zero is an absent denominator with extra steps.
     *
     * `contract_value`, not `maintenance_value`: both are populated on the same
     * 3,292 rows, but only 261 carry a non-zero contract value against 80 for
     * maintenance_value, and contract_value is the column the rest of this
     * codebase treats as the client's commercial figure (0090/0091).
     */
    recorded_value: {
      service_lines: coveredTotal("live domain, hosting, SSL and CDN lines for this client", lines, "price"),
      maintenance_all: coveredTotal(
        "maintenance contracts on file for this client, every period including expired ones",
        plans,
        "contract_value"
      ),
      maintenance_active: coveredTotal(
        "maintenance contracts currently active for this client",
        activePlans,
        "contract_value"
      ),
    },
    ticket_count_recent: (tickets ?? []).length,
  };

  // ---- Where the record disagrees with reality ---------------------------
  //
  // Rupash's R10 decision, 2026-08-16: don't auto-expire domains that no longer
  // resolve, and don't keep a separate SSL-differences screen — but *"need to
  // know such things when we query any data then can flag such thing."*
  //
  // So the check lives here, at the moment somebody is actually asking about
  // this client, rather than in a list nobody opens. `site_checks` is populated
  // by the nightly sweep; this is a read of what it already found, not a live
  // probe (the `live_site_check` tool is there when someone wants one now).
  //
  // ONLY PROBLEMS ARE RETURNED. A healthy site produces no entry at all —
  // otherwise every client-360 answer would carry a paragraph confirming that
  // nothing is wrong, which is how a warning stops being read.
  const domains = [...new Set((websites ?? []).map((w) => w.domain).filter(Boolean))];

  /**
   * What Verz built, when it was never a website. 195 clients have no website
   * row, and for a large share of them that is the CORRECT answer rather than
   * missing data: Laravel's `project_url` holds "Intranet", "Mobile App" or
   * "N/A" because the engagement was an internal system or an app. Gardens by
   * the Bay obviously has a website; Verz was not engaged on it.
   *
   * Derived here, never copied onto `clients`. The value already lives in
   * `maintenance_plans.project_url`, and a second stored copy is the failure
   * this repo keeps re-learning — one that drifts the moment Laravel is edited
   * and nobody re-runs the backfill.
   *
   * NO WEBSITE ROW IS CREATED FOR IT, deliberately. `canonical_domain()`
   * returns NULL for "Intranet", so such a row would carry a null domain, and
   * a website whose generated domain is null is invisible to the sync's own
   * lookup — it gets recreated on every run, forever. That exact defect
   * happened with "Will not renew anymore" and is what verify check 10 exists
   * to catch. `websites` means "a site with a domain"; this is the honest
   * place for everything else.
   *
   * Only computed when there are no websites at all. A client with a real site
   * AND an intranet engagement is already answered by the site.
   */
  const nonWebEngagements = (websites ?? []).length
    ? []
    : [
        ...new Set(
          (maintenancePlans ?? [])
            .map((p) => String(p.project_url ?? "").trim())
            .filter((v) => v && v.toLowerCase() !== "n/a")
        ),
      ];
  let liveFindings: Array<Record<string, unknown>> = [];
  if (domains.length) {
    const { data: checks } = await supabase
      .from("site_checks")
      .select("domain, verdict, dns_resolves, http_status, cert_valid_to, cert_days_remaining, last_checked_at")
      .in("domain", domains)
      .neq("verdict", "up");

    liveFindings = (checks ?? []).map((c) => ({
      domain: c.domain,
      // Said in words, not as a code. "down_no_dns" means nothing to someone
      // reading an answer; "the domain does not resolve at all" is the thing
      // they need to tell the client.
      finding:
        c.verdict === "down_no_dns"
          ? "the domain does not resolve at all — its DNS is gone, so the site is dead for everyone"
          : c.verdict === "down_no_response"
            ? "the domain resolves but the server did not respond when last checked"
            : c.verdict === "bad_cert"
              ? "the SSL certificate is invalid, expired, or does not cover this domain"
              : `unclear (${c.verdict})`,
      last_checked_at: c.last_checked_at,
      cert_valid_to: c.cert_valid_to,
      cert_days_remaining: c.cert_days_remaining,
      note:
        "This is what the site actually did when last checked, and it OVERRIDES the record. " +
        "Mention it — somebody asking about this client wants to know their site is not working, " +
        "even when they asked about something else.",
    }));
  }

  /**
   * 16.C.3 — cross-source verification. Laravel's own contract dates and
   * Lark's own renewals-desk notes are two INDEPENDENT claims about whether
   * this client is still active. Unlike `lifecycle` above, there is no
   * priority order that resolves a disagreement between them — a maintenance-
   * only or hosting-only client is normal and not a conflict, but Laravel
   * showing a live contract while Lark's own words say the client already
   * left or ceased trading is two sources asserting opposite things about the
   * same fact. So it is surfaced, not picked. See lib/brain/cross-source.ts.
   */
  const crossSourceConflict = findCrossSourceConflict(plans, allLines, todaySgt());

  /**
   * ── 16.F.32 — A BUNDLED PLAN COVERS SITES THAT BELONG TO OTHER CLIENT
   *    RECORDS, AND NOTHING HERE COULD SEE IT ──────────────────────────────
   *
   * Rupash, 2026-08-31, after MIRA reported three Terumo sites as lapsed:
   * *"this is wrong data as client renewed all sites and just confirmed last
   * month and starting from 1 sep 2026."*
   *
   * He was right, and every row MIRA read was individually correct. Terumo is
   * held as seven client records (deliberately — CP9, sister companies share
   * a brand and not an identity, and Terumo is that rule's own example). The
   * group renewed everything as ONE plan, `"Terumo 13 websites (2026 MT)"`,
   * 2026-09-01 to 2027-08-31 — filed under the record `"Ichimura Masaki"`.
   * `Terumo Australia` therefore holds nothing but its own expired 2024 plan,
   * and "expired" is what any per-client view derives.
   *
   * **THE COVERAGE IS IN THE DATABASE AND THE SCHEMA CANNOT HOLD IT.**
   * `maintenance_plans.website_id` is ONE website, so a plan covering
   * thirteen records twelve of them nowhere — except in `remarks`, which
   * carries them as a bulleted list of URLs. Measured across all 621 live
   * plans: **15 bundle more than one site, hiding 32 websites** between them.
   * Small, real, and it includes every site in the answer he corrected.
   *
   * READ-TIME, NOT A DERIVED TABLE. Parsing free text into a link table would
   * put a guess into the schema and hand the next sync something to undo —
   * rule S6, the fix that gets reverted every evening. Read here, the parse
   * is a hint attached to an answer, and a wrong one misleads nobody about
   * what is on file.
   *
   * IT DOES NOT DECIDE ANYTHING. It never rewrites `contract_status`, and
   * that restraint is the point: this is a text match, and a text match must
   * not silently turn "expired" into "active" on a commercial record. It adds
   * a note saying where to look, which is exactly what was missing.
   */
  let bundleCoverage: Array<Record<string, unknown>> = [];
  if (domains.length) {
    // ONE query, scoped server-side. `remarks` is free text, so this is a scan
    // — bounded to plans that have not ended, which is ~620 rows rather than
    // the full 4,538.
    const { data: bundlePlans, error: bundleErr } = await supabase
      .from("maintenance_plans")
      .select("id, client_id, project_name, plan_type, start_date, end_date, remarks")
      .gte("end_date", todaySgt())
      .neq("client_id", client.id)
      .or(domains.map((d) => `remarks.ilike.*${d}*`).join(","))
      .limit(20);

    // Destructured and checked, because PostgREST answers a bad column with
    // null data and no throw — which reads as "no other plan covers this"
    // and would restore the exact silence this exists to break.
    if (bundleErr) {
      console.warn(`[client360] bundle-coverage lookup failed: ${bundleErr.message}`);
    } else if (bundlePlans?.length) {
      const owners = new Map<string, string>();
      const ownerIds = [...new Set(bundlePlans.map((p) => p.client_id).filter(Boolean))];
      if (ownerIds.length) {
        const { data: ownerRows } = await supabase.from("clients").select("id, name").in("id", ownerIds);
        for (const o of ownerRows ?? []) owners.set(o.id as string, o.name as string);
      }
      bundleCoverage = bundlePlans.map((p) => {
        // Which of THIS client's domains the plan actually names — so the
        // answer can say which site is covered, not merely that something is.
        const hay = (p.remarks ?? "").toLowerCase();
        return {
          covers_domains: domains.filter((d) => hay.includes(String(d).toLowerCase())),
          plan: p.project_name,
          plan_type: p.plan_type,
          start_date: p.start_date,
          end_date: p.end_date,
          filed_under_client: owners.get(p.client_id as string) ?? p.client_id,
          filed_under_client_id: p.client_id,
        };
      });
    }
  }

  return {
    summary,
    /**
     * `status` is REMOVED from the row, not passed through with a caveat. A
     * caveat beside a field saying "active" loses to the field: the reasoner
     * sees a status column on a client record and uses it, which is exactly
     * what it should be able to do. The honest value is `lifecycle` below.
     */
    client: (({ status: _staleStatus, ...rest }) => rest)(client),
    /**
     * maintained | infrastructure | lapsed | no_dated_records — derived on
     * every read from live plans and service lines, and the same value the
     * admin console shows.
     */
    lifecycle: rollup?.lifecycle ?? "no_dated_records",
    lifecycle_note:
      "This is whether the client is ACTIVE, derived from live maintenance contracts and service lines. " +
      "There is no usable status column on the client record: the syncs set one at creation and never revisit it, " +
      "so it reads 'active' for 58% of clients that have nothing live. Answer 'are they still a client' from this. " +
      "'maintained' = a live maintenance contract; 'infrastructure' = domain/hosting/SSL still live but no contract; " +
      "'lapsed' = everything they had has expired; 'no_dated_records' = nothing with a date on file.",
    ...(rollup?.next_expiry
      ? { next_expiry: rollup.next_expiry, days_until_next_expiry: rollup.days_until_expiry }
      : {}),
    // Deliberately named so it cannot be skimmed past. Absent entirely when
    // every domain is healthy.
    ...(liveFindings.length ? { live_problems: liveFindings } : {}),
    // 16.C.3. Absent entirely when the two sources agree (505 of 3,486 clients
    // carry a live Laravel contract; 5 of those also carry a Lark departure
    // note today) — the same "only problems are returned" rule as live_problems,
    // so this cannot be skimmed past on the handful of clients where it fires.
    ...(crossSourceConflict.hasConflict
      ? {
          cross_source_conflict: {
            laravel_live_plans: crossSourceConflict.laravelLivePlans,
            lark_departure_lines: crossSourceConflict.larkDepartureLines,
            all_live_lines_depart: crossSourceConflict.allLiveLinesDepart,
          },
          cross_source_conflict_note: crossSourceConflict.message,
        }
      : {}),
    /**
     * THE CLIENT'S OWN PEOPLE ONLY. Verz employees recorded against a client —
     * the sales rep or PM, 21 of them across 12 clients — are split out below
     * rather than listed here, because "who do I email about this site" was
     * answering with Verz's own salesman. `is_verz_staff` is a generated column
     * (0074), so this cannot drift from what the database thinks.
     */
    contacts: (contacts ?? []).filter((c) => !c.is_verz_staff),
    /**
     * Kept and labelled rather than hidden: "Hou Feng handles this account" is
     * real and useful, it is just not a client contact. Absent entirely when
     * there are none, so the common case carries no empty key.
     */
    ...((contacts ?? []).some((c) => c.is_verz_staff)
      ? {
          verz_team: (contacts ?? []).filter((c) => c.is_verz_staff),
          verz_team_note:
            "These are VERZ employees (the sales rep or project manager for this account), not the client's own contacts. " +
            "Never give one of these as the person to contact AT the client. Use them to say who at Verz handles the account.",
        }
      : {}),
    websites: websites ?? [],
    /**
     * The site-grouped view of everything below. PREFER THIS when answering
     * "what do they have" — each entry already says what is live on that
     * specific domain, which the flat lists below cannot. The flat lists
     * remain for callers that predate this and for whole-client totals.
     */
    sites,
    ...(unattributed.maintenance.length || unattributed.service_lines.length || unattributed.tickets_total
      ? { not_site_specific: unattributed }
      : {}),
    // Absent unless the company really is filed as several rows, so the common
    // case carries no empty key and nobody reads a group where there is none.
    ...(groupMembers.length
      ? {
          group_members: groupMembers,
          group_note:
            "This company is deliberately held as several client records (sister companies or separate legal entities). " +
            "They are NOT duplicates and must not be merged. Records above cover only this entity; the others are listed so the group can be seen.",
        }
      : {}),
    // Absent entirely when the client has a website, so a reader never sees an
    // empty "no site" field beside a perfectly good domain.
    ...(nonWebEngagements.length
      ? {
          no_website_reason: nonWebEngagements,
          no_website_note:
            "This client has no website on record because the work was not a website — Laravel's Project URL says what it was instead " +
            "(e.g. Intranet, Mobile App). Do NOT report this as a missing domain or a data gap, and do not go looking for their public site.",
        }
      : {}),
    domains: byType("domain"),
    hosting: byType("hosting"),
    ssl: byType("ssl"),
    cdn: byType("cdn"),
    service_lines: lines,
    ...(removedLines.length
      ? {
          service_lines_removed_from_lark: removedLines,
          service_lines_removed_note:
            "These lines were deleted from the Lark renewals Base and no longer exist at source. " +
            "They are kept as history and are NOT upcoming renewals — never list them as something to chase or renew.",
        }
      : {}),
    maintenance_plans: plans,
    /**
     * 16.F.32. Absent unless a live plan under ANOTHER client record names one
     * of this client's domains — so the ordinary client carries no empty key.
     *
     * The note is written to be read by the model at the moment it is about to
     * say "lapsed", because that is the sentence that was wrong.
     */
    ...(bundleCoverage.length
      ? {
          covered_by_bundled_plan: bundleCoverage,
          covered_by_bundled_plan_note:
            "IMPORTANT — one or more of this client's websites are named inside a LIVE maintenance plan filed under a DIFFERENT client record " +
            "(large groups often renew every site as one bundle, recorded against whichever record the contract was raised on). " +
            "This client's own plans may therefore look expired while the sites themselves are still covered. " +
            "Do NOT describe these sites as lapsed, expired or uncovered without saying that the bundled plan exists and naming it. " +
            "This is read from the plan's remarks text, so treat it as a pointer to check, not as a confirmed contract for this client — " +
            "and never restate it as a contract value or a commercial fact.",
        }
      : {}),
    recent_tickets: tickets ?? [],
  };
}
