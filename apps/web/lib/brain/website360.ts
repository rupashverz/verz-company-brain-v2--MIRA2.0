import type { SupabaseClient } from "@supabase/supabase-js";
import { hoursTracking, hoursCaveat } from "./hours-tracking.ts";

/**
 * Everything Verz knows about ONE website.
 *
 * WHY A SECOND 360 RATHER THAN A FILTER ON THE FIRST
 *
 * `client_360` answers "what does this company have". This answers "what is the
 * story of this site", and they are different questions that different people
 * ask. A support agent holding a ticket about `boekicars.com` does not want
 * Boeki's other domain, its other hosting line and its other three contracts;
 * they want to know whether THIS site is hosted here, whether its SSL is valid,
 * whether there is a live maintenance contract covering it, and how many hours
 * are left on it.
 *
 * That last one is the question with commercial teeth and it had no screen at
 * all. Maintenance attaches to a domain (Laravel's `project_url`), service
 * credits attach to the plan, and a ticket is about a domain — so **"is this
 * ticket in scope, and do they have hours"** is a domain-scoped question that
 * previously required joining three tables by eye.
 *
 * It is buildable because the foreign keys were already there, which was
 * measured before any of this was written rather than hoped for:
 * `maintenance_plans.website_id` 99% populated, `tickets.website_id` 69%,
 * `service_lines.website_id` 63% — and within the 178 clients holding more than
 * one site, where attribution actually matters, 100% of plans and 100% of
 * tickets resolve to a specific site.
 *
 * IDENTITY IS THE WEBSITE ROW, NOT THE DOMAIN STRING. 18 domains have more than
 * one website row (sync-verify check 3 reports them), so resolving by domain
 * text would silently pick one and hide the other. Callers pass the uuid; the
 * domain lookup below is a convenience that says outright when it was ambiguous
 * rather than choosing for you.
 */

export type Website360 = Awaited<ReturnType<typeof getWebsite360>>;

export async function getWebsite360(supabase: SupabaseClient, websiteId: string) {
  const { data: website, error: websiteError } = await supabase
    .from("websites")
    .select("*")
    .eq("id", websiteId)
    .maybeSingle();
  if (websiteError) throw new Error(websiteError.message);
  if (!website) return null;

  const [
    { data: status },
    { data: lineCoverage },
    { data: plans },
    { data: tickets },
    { data: uptime },
    { data: client },
  ] = await Promise.all([
    supabase
      .from("v_website_status")
      .select("site_status, latest_plan_end, latest_line_expiry, maintenance_plans, hosting_lines, ssl_lines, domain_lines, cdn_lines")
      .eq("website_id", websiteId)
      .maybeSingle(),
    // 0163. Almost always exactly this website's own service_lines rows —
    // v_service_line_coverage (0163) only differs when a real purchase is
    // shared across several domains (domain_linked holding more than one),
    // which a plain `.eq("website_id", ...)` fetch silently misses, as it
    // did live for tipex.com.sg's real, active hosting ("is this website
    // hosted by us?" answered "no") until this was found and fixed.
    supabase.from("v_service_line_coverage").select("line_id").eq("website_id", websiteId),
    supabase
      .from("maintenance_plans")
      .select("*, maintenance_types(id, title, is_paid_service_credit)")
      .eq("website_id", websiteId)
      .order("end_date", { ascending: false }),
    supabase
      .from("tickets")
      .select("id, freshdesk_ticket_id, subject, status, priority, requester_email, created_at, resolved_at")
      .eq("website_id", websiteId)
      // 16.0.7.2.2. Human only — see client360. A site with a flapping monitor
      // would otherwise show 20 alerts and none of its actual support history.
      .eq("source_class", "human")
      .order("created_at", { ascending: false })
      .limit(20),
    // 16.0.7.5. The monitor alerts are not discarded, they are counted. This is
    // the answer to "why does this client keep complaining" — and the 90-day
    // figure is the one that matters: paccom.com.sg leads all-time with 2,257
    // and has been quiet since March, while floraltrain.com.sg has 27 in the
    // last 90 days. All-time points at history; 90 days points at now.
    supabase.from("v_uptime_signal").select("*").eq("website_id", websiteId).maybeSingle(),
    website.client_id
      ? supabase.from("clients").select("id, name, status, parent_account_id").eq("id", website.client_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  // 0163/0164 — the covered lines' actual rows, fetched once the coverage
  // mapping (above, in the parallel batch) is known. Deliberately no
  // source_deleted_at filter here, matching this function's own pre-0163
  // behaviour: `live`/`removed` below is where that split has always
  // happened, and v_service_line_coverage (0164) surfaces a soft-deleted
  // line's coverage row unconditionally for exactly this reason.
  const lineIds = (lineCoverage ?? []).map((c) => c.line_id);
  const { data: lines } = lineIds.length
    ? await supabase.from("service_lines").select("*").in("id", lineIds).order("expires_at", { ascending: true })
    : { data: [] as never[] };

  // Contacts are held at CLIENT level, so they are fetched from the owner and
  // flagged rather than filtered. A contact whose email domain matches this
  // site is very likely the right person to write to, but "likely" is not
  // "only" — dropping the others would hide the actual account manager
  // whenever they use a personal or a parent-company address.
  const { data: contacts } = website.client_id
    ? await supabase.from("contacts").select("*").eq("client_id", website.client_id)
    : { data: [] };
  const siteDomain = String(website.domain ?? "").toLowerCase();
  // Verz's own staff are split out, not ranked (0074). Without this a Verz
  // salesman recorded against the client sorts in among the people to email
  // about the site — and on a site whose only contacts are Verz's, he sorts
  // first.
  const contactsRanked = (contacts ?? [])
    .filter((c) => !c.is_verz_staff)
    .map((c) => ({
      ...c,
      matches_this_domain:
        !!siteDomain && String(c.email ?? "").toLowerCase().split("@")[1] === siteDomain,
    }))
    .sort((a, b) => Number(b.matches_this_domain) - Number(a.matches_this_domain));
  const verzTeam = (contacts ?? []).filter((c) => c.is_verz_staff);

  const live = (lines ?? []).filter((l) => !l.source_deleted_at);
  const removed = (lines ?? []).filter((l) => l.source_deleted_at);
  const byType = (t: string) => live.filter((l) => l.line_type === t);

  const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Singapore" }))
    .toISOString()
    .slice(0, 10);

  const planRows = (plans ?? []).map((p) => {
    const { maintenance_types: type, ...rest } = p as typeof p & {
      maintenance_types?: { id: number; title: string; is_paid_service_credit?: boolean } | null;
    };
    return {
      ...rest,
      plan_type: type?.title ?? rest.plan_type,
      credit_type: type ? (type.is_paid_service_credit ? "paid" : "free") : null,
      is_current: !!rest.end_date && rest.end_date >= today && (!rest.start_date || rest.start_date <= today),
    };
  });
  const currentPlan = planRows.find((p) => p.is_current) ?? null;

  // The support question, answered outright instead of left to be assembled.
  //
  // "Hours remaining" is deliberately NOT redacted anywhere in this system —
  // Rupash: "service credits balances can be visible to staffs as those are not
  // sensitive data". It is operational: it is what the person answering the
  // ticket needs. `contract_value` beside it is commercial and IS redacted, by
  // the walk in redact.ts.
  const coverage = {
    covered_by_live_contract: !!currentPlan,
    plan_type: currentPlan?.plan_type ?? null,
    contract_ends: currentPlan?.end_date ?? null,
    hours_contracted: currentPlan?.man_hours ?? null,
    hours_used: currentPlan?.used_man_hours ?? null,
    hours_remaining: currentPlan?.bal_man_hours ?? null,
    credit_type: currentPlan?.credit_type ?? null,
    // 16.0.8.3 — see client360. Only when there is a plan to qualify.
    ...(currentPlan
      ? (() => {
          // 16.0.8.5: the BALANCE decides whether the caveat is about an untouched
          // allowance or about an absence. Without these two the function cannot
          // tell them apart and correctly degrades to the weaker sentence.
          const t = hoursTracking({
            used_man_hours: currentPlan.used_man_hours,
            start_date: currentPlan.start_date,
            end_date: currentPlan.end_date,
            bal_man_hours: currentPlan.bal_man_hours,
            man_hours: currentPlan.man_hours,
          });
          const c = hoursCaveat(t);
          return c ? { hours_tracking: t, hours_caveat: c } : { hours_tracking: t };
        })()
      : {}),
  };

  const { data: siteCheck } = siteDomain
    ? await supabase
        .from("site_checks")
        .select("verdict, dns_resolves, http_status, cert_valid_to, cert_days_remaining, last_checked_at")
        .eq("domain", siteDomain)
        .order("last_checked_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    : { data: null };

  return {
    website,
    client,
    site_status: status?.site_status ?? "no_dated_records",
    coverage,
    domains: byType("domain"),
    hosting: byType("hosting"),
    ssl: byType("ssl"),
    cdn: byType("cdn"),
    other_lines: live.filter((l) => !["domain", "hosting", "ssl", "cdn"].includes(l.line_type)),
    // Kept, never dropped: a line removed from the Lark Base is history, and
    // CP0 forbids collapsing it. Under a key that cannot be mistaken for live.
    ...(removed.length ? { lines_removed_from_lark: removed } : {}),
    maintenance: planRows,
    current_plan: currentPlan,
    tickets: tickets ?? [],
    contacts: contactsRanked,
    ...(verzTeam.length ? { verz_team: verzTeam } : {}),
    ...(siteCheck && siteCheck.verdict !== "up" ? { live_problem: siteCheck } : {}),
    // Only when there is something to say. A site with no monitor alerts should
    // not carry a block of zeroes implying it is monitored and healthy — it may
    // simply not be monitored at all, and those are different facts.
    ...(uptime && Number(uptime.down_alerts) > 0
      ? {
          uptime_signal: {
            down_alerts: Number(uptime.down_alerts),
            down_alerts_90d: Number(uptime.down_alerts_90d),
            last_down_at: uptime.last_down_at,
          },
        }
      : {}),
  };
}

/**
 * Resolve a domain string to website rows. Returns ALL matches, because 18
 * domains genuinely have more than one row and picking one would hide the
 * other — the caller decides, or shows the choice.
 */
export async function findWebsitesByDomain(supabase: SupabaseClient, domain: string) {
  const needle = String(domain ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  if (!needle) return [];
  const { data, error } = await supabase
    .from("websites")
    .select("id, domain, client_id, clients(name)")
    .eq("domain", needle);
  if (error) throw new Error(error.message);
  return data ?? [];
}
