import type { SupabaseClient } from "@supabase/supabase-js";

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

export async function getClient360(supabase: SupabaseClient, id: string) {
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
    supabase
      .from("maintenance_plans")
      .select("*, maintenance_types(id, title, is_paid_service_credit)")
      .eq("client_id", client.id),
    supabase
      .from("tickets")
      .select("*")
      .eq("client_id", client.id)
      .order("created_at", { ascending: false })
      .limit(5),
  ]);

  const [{ data: serviceLines }, { data: projectTypes }, { data: hostingTypes }] = await Promise.all([
    supabase
      .from("service_lines")
      .select("*")
      .eq("client_id", client.id)
      .order("expires_at", { ascending: true }),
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
  const primaryContact =
    (contacts ?? []).find((c) => c.is_primary && c.email) ??
    (contacts ?? []).find((c) => c.email) ??
    (contacts ?? [])[0] ??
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

  return {
    summary,
    client,
    // Deliberately named so it cannot be skimmed past. Absent entirely when
    // every domain is healthy.
    ...(liveFindings.length ? { live_problems: liveFindings } : {}),
    contacts: contacts ?? [],
    websites: websites ?? [],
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
    recent_tickets: tickets ?? [],
  };
}
