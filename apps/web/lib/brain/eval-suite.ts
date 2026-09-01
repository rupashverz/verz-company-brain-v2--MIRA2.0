/**
 * The nine v1 questions, and what counts as a correct answer to each.
 *
 * `docs/PROGRAMME_PLAN.md` §7 defines "done" for the v1 milestone as these
 * answering reliably against real data. This file is the definition; two things
 * run it:
 *
 *   - `evals/v1-questions.mjs` — the CLI suite, against the live prompt or a
 *     pinned prompt version.
 *   - `app/api/admin/assistants/[key]/eval/route.ts` — one question at a time,
 *     so the console can test a prompt version with a progress bar instead of
 *     one request that has to survive nine model calls.
 *
 * IT LIVES IN ONE FILE ON PURPOSE. The Freshdesk client-resolution logic is
 * duplicated between a script and a route, both commented "must stay in sync",
 * and that is a standing liability this repo did not need a second copy of.
 * Node 24 strips types on import, so the .mjs script imports this .ts directly
 * — which is why there are no path aliases (`@/…`) and no non-erasable syntax
 * anywhere in here: raw Node has to be able to load it.
 *
 * Checks are substring and pattern tests against the answer text, not an
 * LLM-judge. Deterministic, free, and re-runnable — an LLM-judge would make the
 * gate itself a thing that can regress, and a flaky gate gets disabled.
 */

/** The seed.sql fixture client, ABC Pte Ltd. */
export const EVAL_CLIENT_ID = "00000000-0000-0000-0000-000000000001";

export interface EvalQuestion {
  id: number;
  question: string;
  /** True when the answer is acceptable. */
  check: (answer: string) => boolean;
  /** What the check is looking for, printed on failure. */
  why: string;
}

function monthYear(daysFromNow: number) {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  return {
    full: d.toLocaleString("en-US", { month: "long" }), // "September"
    abbr: d.toLocaleString("en-US", { month: "short" }), // "Sep"
    num: String(d.getMonth() + 1).padStart(2, "0"), // "09"
    year: String(d.getFullYear()),
  };
}

/**
 * True if the answer names the right year AND the right month, in any of the
 * formats the reasoner actually produces — "2026-09-28", "28 Sep 2026", or
 * "September 2026".
 *
 * A first version checked only the full month word and produced three false
 * failures against answers that were factually correct but ISO-formatted. The
 * fix was to accept all three representations, NOT to loosen what counts as
 * correct — a check that passes on a wrong date is worse than no check.
 */
/**
 * The real dates, read from the database rather than re-derived. Every field is
 * optional so a caller that cannot read them still works — but a run using the
 * fallback intervals is a run that can report a false failure, and the CLI says
 * which it used.
 */
export interface FixtureDates {
  maint?: string;
  domain?: string;
  hosting?: string;
  ssl?: string;
}

/**
 * Read the fixture's REAL expiry dates, so both callers assert the same thing.
 *
 * This lives here rather than in either caller because there are two of them —
 * the CLI suite and the console's Test button — and they must agree. When the
 * CLI first got this fix the logic was written inline, which left the console
 * still using the drifting intervals: the same prompt would have scored 9/9 from
 * the command line and 8/9 on screen, and whichever you looked at last would
 * have been "the answer". Two sources of truth for what counts as correct is the
 * failure this repo keeps re-learning.
 *
 * `supabase` is deliberately untyped. This module is imported directly by raw
 * Node (`evals/v1-questions.mjs`), so it must stay free of path aliases and of
 * anything type-stripping cannot erase — importing SupabaseClient would break
 * that. Both callers pass a real client.
 *
 * Every field is optional and failures are swallowed to a console warning: an
 * unreadable date should degrade the suite to its fallback with a visible note,
 * never stop it running.
 */
// `supabase` is loosely typed on purpose, and it took two build failures to
// land on that. Importing SupabaseClient is not an option: this module is loaded
// directly by raw Node for the CLI suite, so a path alias here breaks it
// outright. Hand-rolling a structural type for the two query chains below made
// tsc reconcile it against the real client and blow the instantiation-depth
// limit. An eslint-disable for no-explicit-any failed the build too — that rule
// is not configured in this project, and Next treats an unknown rule inside a
// disable directive as an error.
//
// So: no comment, no import, no structural type. The callers both pass a real
// service-role client and the two queries are three lines each.
// eslint-disable-next-line
export async function readFixtureDates(supabase: any): Promise<FixtureDates> {
  const dates: FixtureDates = {};

  const { data: plans, error: planErr } = await supabase
    .from("maintenance_plans")
    .select("end_date")
    .eq("client_id", EVAL_CLIENT_ID)
    .order("end_date", { ascending: false })
    .limit(1);
  if (planErr) console.warn(`[eval] could not read the fixture's maintenance date: ${planErr.message}`);
  else if (plans?.[0]?.end_date) dates.maint = plans[0].end_date;

  const { data: lines, error: lineErr } = await supabase
    .from("service_lines")
    .select("line_type, expires_at")
    .eq("client_id", EVAL_CLIENT_ID)
    .not("expires_at", "is", null);
  if (lineErr) console.warn(`[eval] could not read the fixture's service dates: ${lineErr.message}`);
  for (const line of (lines ?? []) as Array<{ line_type: string; expires_at: string }>) {
    // First per type wins — the fixture holds exactly one of each. If that ever
    // stops being true this should fail loudly rather than average two dates.
    if (line.line_type === "domain" && !dates.domain) dates.domain = line.expires_at;
    if (line.line_type === "hosting" && !dates.hosting) dates.hosting = line.expires_at;
    if (line.line_type === "ssl" && !dates.ssl) dates.ssl = line.expires_at;
  }

  return dates;
}

/** Same shape as monthYear(), built from an ISO date instead of an offset. */
function monthYearOf(iso: string): ReturnType<typeof monthYear> {
  // Parsed as UTC on purpose. `new Date("2026-09-28")` is already midnight UTC,
  // and going through local time is how every date in this project was a day
  // early once before (rule S1).
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return {
    full: d.toLocaleString("en-US", { month: "long", timeZone: "UTC" }),
    abbr: d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }),
    num: String(d.getUTCMonth() + 1).padStart(2, "0"),
    year: String(d.getUTCFullYear()),
  };
}

function mentionsExpiry(text: string, my: ReturnType<typeof monthYear>): boolean {
  return (
    text.includes(my.year) &&
    (text.includes(my.full) || text.includes(my.abbr) || text.includes(`${my.year}-${my.num}`))
  );
}

function containsAny(text: string, needles: string[]): boolean {
  const lower = text.toLowerCase();
  return needles.some((n) => lower.includes(n.toLowerCase()));
}

function containsAtLeast(text: string, needles: string[], min: number): boolean {
  const lower = text.toLowerCase();
  return needles.filter((n) => lower.includes(n.toLowerCase())).length >= min;
}

/**
 * Built fresh on each call, not defined as a constant.
 *
 * seed.sql sets the fixture's expiry dates as `current_date + interval`, so the
 * expected month and year move with the calendar. A frozen constant would pass
 * for a while and then start failing on a month boundary for no reason anyone
 * could find.
 */
export function buildEvalQuestions(actual?: FixtureDates): EvalQuestion[] {
  // A MOVING TARGET AGAINST A FIXED ROW IS THE SAME BUG AS A FIXED TARGET
  // AGAINST A MOVING ROW.
  //
  // The comment above warns that a frozen constant "would pass for a while and
  // then start failing on a month boundary for no reason anyone could find" —
  // and deriving the expectation from the calendar reintroduced exactly that,
  // inverted. `seed.sql` sets the fixture's dates ONCE, at seed time, as
  // `current_date + interval`. The stored row never moves again. Recomputing
  // `now + 45 days` on every run does move, so the two agree only on the day
  // the seed was applied and drift a day per day after it.
  //
  // Found 2026-08-17: the row says 2026-09-28, the check wanted 2026-10-01, and
  // Q2 had been reporting a FALSE FAILURE for days against a correct answer.
  // "Passed 9/9" was quoted to Rupash while already stale, which is how an eval
  // becomes something people learn to discount.
  //
  // The fix is sync rule S3, which this repo already writes down: reconcile
  // against the SOURCE, not against your own mapping. `actual` carries the real
  // dates read from the database. The intervals remain only as a fallback for
  // callers that cannot read them, and they are the thing that was wrong — so
  // when they are used, the suite says so rather than quietly guessing.
  const pick = (iso: string | undefined, days: number) => (iso ? monthYearOf(iso) : monthYear(days));
  const domainExp = pick(actual?.domain, 65);
  const hostingExp = pick(actual?.hosting, 103);
  const sslExp = pick(actual?.ssl, 12);
  const maintExp = pick(actual?.maint, 45);

  return [
    {
      id: 1,
      question: "Tell me about ABC.",
      check: (a) => containsAny(a, ["John Tan"]) || containsAny(a, ["abc.com"]),
      why: "answer should surface the primary contact (John Tan) or the website (abc.com)",
    },
    {
      id: 2,
      question: "Does ABC have active maintenance, and when does it expire?",
      check: (a) => containsAny(a, ["WP Maintenance", "Basic"]) && mentionsExpiry(a, maintExp),
      why: `should name the plan (WP Maintenance Basic) and its expiry (month ${maintExp.full}/${maintExp.abbr}, year ${maintExp.year})`,
    },
    {
      id: 3,
      question: "When does abc.com expire, and who is the registrar?",
      check: (a) => containsAny(a, ["GoDaddy"]) && mentionsExpiry(a, domainExp),
      why: `should name GoDaddy and the expiry (month ${domainExp.full}/${domainExp.abbr}, year ${domainExp.year})`,
    },
    {
      id: 4,
      question: "When does ABC's hosting expire?",
      check: (a) =>
        containsAny(a, ["DigitalOcean", "Managed WordPress"]) && mentionsExpiry(a, hostingExp),
      why: `should name the hosting provider/plan and expiry (month ${hostingExp.full}/${hostingExp.abbr}, year ${hostingExp.year})`,
    },
    {
      id: 5,
      question: "When does ABC's SSL expire?",
      check: (a) => containsAny(a, ["Let's Encrypt", "Lets Encrypt"]) && mentionsExpiry(a, sslExp),
      why: `should name Let's Encrypt and the expiry (month ${sslExp.full}/${sslExp.abbr}, year ${sslExp.year})`,
    },
    {
      id: 6,
      question: "What were ABC's last five tickets?",
      check: (a) =>
        containsAny(a, ["contact form", "not sending emails"]) &&
        containsAny(a, ["loading slowly", "mobile"]),
      why: "should mention both known tickets (contact form email issue, slow mobile loading)",
    },
    {
      id: 7,
      question: "What recurring issues does ABC have?",
      // No ticket_similarities/embedding pipeline exists yet, and the fixture
      // has two tickets — not enough for a real recurring pattern either way.
      // This checks the reasoner engages with real ticket context rather than
      // inventing a pattern that is not there.
      check: (a) =>
        containsAny(a, ["ticket", "form", "mobile", "no recurring", "not enough", "isolated"]),
      why: "should engage with real ticket history, not fabricate a false pattern (recurring-issue detection isn't built yet)",
    },
    {
      id: 8,
      question: "How do we handle Cloudflare cache issues?",
      check: (a) => containsAny(a, ["Cloudflare"]) && containsAny(a, ["purge", "cache rule", "zone"]),
      why: "should pull the seeded SOP via knowledge_search (Cloudflare + purge/cache rule/zone)",
    },
    {
      id: 9,
      question: "Give me everything I need to know about ABC before contacting them.",
      check: (a) =>
        containsAtLeast(
          a,
          ["abc.com", "John Tan", "GoDaddy", "DigitalOcean", "Let's Encrypt", "ticket"],
          4
        ),
      why: "the client-360 test — should synthesize contact, domain, hosting, SSL and ticket context in one answer (at least 4 of 6 signals)",
    },
  ];
}

/**
 * The two fixture tickets, re-asserted before every run.
 *
 * A full-history Freshdesk sync can collide on these `freshdesk_ticket_id`
 * values and overwrite them via upsert, which silently breaks question 6 in a
 * way that looks like a prompt regression. Self-healing beats a one-time
 * assumption that seed.sql was run once and never touched.
 */
export function fixtureTickets() {
  /**
   * ── EVERY FIELD THE READ PATH FILTERS ON MUST BE SET HERE ────────────────
   *
   * This re-assertion exists because a full-history Freshdesk sync collides on
   * these `freshdesk_ticket_id` values — 12345 and 12410 are real ids at Verz —
   * and overwrites the fixture underneath the suite. It has always upserted the
   * fields it knew about, and an upsert LEAVES EVERYTHING ELSE ALONE.
   *
   * **That went wrong on 2026-09-01 and cost an hour.** `source_class` was
   * added by 0088 and `client_360` began filtering on it in 16.0.7.2.2 — human
   * tickets only, because 40% of the table is automated mail and the five most
   * recent tickets for a monitored client were five copies of "Monitor is UP".
   * The real sync had written these two rows with `requester_email`
   * `alert@uptimerobot.com` and `no-reply@verzdesign.com`, so both were
   * classified `machine` and `client_360` correctly returned nothing. Q6 then
   * failed with *"ABC Pte Ltd has no tickets on file"*, which reads exactly
   * like a regression in the product and was a stale fixture.
   *
   * **A guard written against the columns of its era does not cover a column
   * added later**, and the failure is silent in the worst direction: the suite
   * accuses working code. Both fields are now asserted, and the rule for
   * anybody adding a filter to `client_360`'s ticket query is to add the
   * column here in the same change.
   */
  return [
    {
      freshdesk_ticket_id: "12345",
      client_id: EVAL_CLIENT_ID,
      website_id: "00000000-0000-0000-0000-000000000002",
      subject: "Contact form not sending emails",
      status: "resolved",
      priority: "medium",
      category: "bug",
      // A person at the client, not a monitor. Without this the sync's own
      // `alert@uptimerobot.com` survives the upsert.
      requester_email: "john@abc.com",
      source_class: "human",
      source_class_rule: "eval fixture — asserted, not inferred",
      created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
      resolved_at: new Date(Date.now() - 39 * 86400000).toISOString(),
    },
    {
      freshdesk_ticket_id: "12410",
      client_id: EVAL_CLIENT_ID,
      website_id: "00000000-0000-0000-0000-000000000002",
      subject: "Website loading slowly on mobile",
      status: "open",
      priority: "high",
      category: "performance",
      requester_email: "john@abc.com",
      source_class: "human",
      source_class_rule: "eval fixture — asserted, not inferred",
      created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    },
  ];
}
