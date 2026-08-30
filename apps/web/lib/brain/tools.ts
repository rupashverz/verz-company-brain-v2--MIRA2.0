import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmToolDef } from "@/lib/brain/llm/types";
import { getClient360 } from "@/lib/brain/client360";
import { getWebsite360, findWebsitesByDomain } from "@/lib/brain/website360";
import { checkSite, compareWithRecord } from "@/lib/brain/live-check";
import { redactMoney, coveredTotal } from "@/lib/brain/redact";
// ONE TOOL, ONE THING (2026-08-29). The specialists the agent orchestrates
// instead of one client_360 that fetches everything. See tools-focused.ts.
import {
  getMaintenance,
  getServiceCredits,
  getDomains,
  getHosting,
  getSsl,
  getCdn,
  getContacts,
  getWebsites,
} from "@/lib/brain/tools-focused";
import { cite, denominatedCount } from "@/lib/brain/provenance";
import { loadTruth, qualifier, type TruthDeclaration } from "@/lib/brain/truth-hierarchy";
import { isVerzOwnDomain } from "@/lib/verz-domains";
import { consumePrefetch, firePrefetch } from "@/lib/brain/prefetch";
import { stripToBareDomain, buildPrefetchCandidates } from "@/lib/brain/prefetch-candidates";
import type { SecurityContext, CapabilitySet } from "@/lib/brain/security-context";

/**
 * 16.A.7 — PRE-EMPTIVE FIRST LOOKUP. Fire `search_clients` speculatively, at
 * request start, before the model has decided to call it.
 *
 * Candidate selection lives in prefetch-candidates.ts (dependency-free, so it
 * can be unit-tested without Supabase — see its header for the measured
 * reason a NAIVE "just fire the raw question" does not work for a
 * sentence-shaped question, and the scope decision that follows from it). The
 * cache mechanics live in prefetch.ts, also dependency-free. This function is
 * the one place that joins them to `executeBrainTool`, and it is deliberately
 * thin: given the file that owns `search_clients`'s real matching logic is
 * this one, wiring the speculative call through `executeBrainTool` itself
 * (rather than a second, parallel implementation) is what guarantees the
 * prefetch can never answer a query differently than a live call would —
 * there is only one implementation of what `search_clients` does, and this
 * runs it early.
 *
 * TOOL-GATED, THE SAME GATE A LIVE CALL GETS. `security.allowedTools` is
 * exactly what `route.ts` already computed via `allowedToolNames()` before this
 * is called — undefined means unrestricted (service callers, allow_all mode),
 * and a restricted set that lacks BOTH `search_clients` and `find_client`
 * (which recurses into it) means this identity could never have reached this
 * tool live, so a prefetch must not reach it on their behalf either.
 * `security.capabilities` rides along for the same reason, even though
 * `search_clients`'s own result carries no money fields today (verified by
 * reading its case body) — if that ever changes, the prefetch inherits the fix
 * automatically, because it calls the exact same function.
 *
 * ── 16.F.10: ONE CONTEXT, NOT TWO ADJACENT `Set<string> | undefined` ────────
 *
 * This function's signature WAS the roadmap item's own worked example, still
 * live on 2026-08-25 after 15.3.1 had fixed the one it actually named:
 *
 *     firePrefetchForQuestion(conversationId, supabase, question,
 *                             capabilities, allowedTools)
 *
 * Five positional parameters whose last two were the identical type, so
 * `firePrefetchForQuestion(id, sb, q, tools, caps)` compiled cleanly and gated
 * on the wrong thing at both ends — the tool gate would test a capability set
 * for `search_clients` and the redactor would test a tool-name set for
 * `client.money`. It happens to fail CLOSED in both directions, which is luck
 * about which strings live in which set, not a property anybody designed.
 *
 * There is now one argument and nothing to swap.
 *
 * FIRE-AND-FORGET. This function itself is synchronous — it starts up to
 * three concurrent `executeBrainTool` calls and returns without waiting on
 * any of them. The caller (route.ts) runs this immediately before
 * `routeQuestion()`'s own classification call, so the two race rather than
 * queue.
 */
export function firePrefetchForQuestion(
  conversationId: string,
  supabase: SupabaseClient,
  question: string,
  security: SecurityContext
): void {
  const allowedTools = security.allowedTools;
  if (allowedTools && !allowedTools.has("search_clients") && !allowedTools.has("find_client")) return;

  for (const candidate of buildPrefetchCandidates(question)) {
    // No requestContext on THIS call — it must always take the real,
    // Postgres-querying path, never short-circuit against the very cache
    // entry it is in the middle of populating.
    firePrefetch(conversationId, candidate, () =>
      executeBrainTool(supabase, "search_clients", { query: candidate }, security.capabilities)
    );
  }
}

/**
 * The reasoner's tool set. Kept intentionally small — search_clients +
 * client_360 cover most of the nine v1 questions (contacts, websites,
 * domain/hosting/SSL expiry, recent tickets, man-hours) in one round trip
 * each, and knowledge_search covers the SOP-lookup questions. More tools
 * (recurring_issues, standalone domain_lookup) are additive later, not a
 * redesign, once real ticket volume makes a dedicated similarity search
 * worth its own tool.
 *
 * JSON Schema is hand-written rather than derived from Zod: only three
 * tools, each with 1-2 string params, doesn't earn a codegen dependency.
 *
 * ── IF YOU ADD A TOOL, GIVE IT A `tool_sources` ROW (16.B.12, 0117) ─────────
 *
 * A tool is offered only when every connection its result can contain is one
 * the agent draws on — `assistant_sources` bounds the agent, `tool_sources`
 * says what each tool reaches, and `assistant_permitted_tools()` intersects
 * them. **A tool with no `tool_sources` row is REFUSED**, deliberately: the
 * empty set is a subset of everything, so an undeclared tool would otherwise
 * ship unbounded, which is the defect that item exists to close.
 *
 * Declared in the migration and not here because `assistant_tools` already
 * keeps a tool's `permission_key` as data, and because the rule has to be
 * readable from SQL. `npm run eval:sources` compares the two lists in both
 * directions — a tool with no row is unreachable, a row with no tool is a
 * bound over something that does not exist — the same assertion
 * `check-tool-reachability.mjs` makes about `assistant_tools`, which exists
 * because `website_360` was built, dispatched, documented and unreachable.
 *
 * Declare what the IMPLEMENTATION touches, not what the description says: the
 * `live_checks` rows on `client_360` and `website_360` are there because
 * `client360.ts` reads `site_checks`, which no reader of the tool description
 * would guess.
 */
export const brainTools: LlmToolDef[] = [
  {
    name: "search_clients",
    description:
      "Search for Verz clients. Every result carries `lifecycle` (maintained / infrastructure / lapsed / no_dated_records), which is the ONLY correct answer to whether they are still an active client — derived on read, never a stored status. Matches broadly and on purpose, the way staff actually search: company name (full or short — 'ABC' finds 'ABC Pte Ltd'), a contact person's name (Laravel sometimes stores the contact instead of the company as the client name), website/domain in any format (with or without https://, www., or a trailing slash — all normalized before matching), project name, a contact's email address, or a colleague's email — searching one person's email also surfaces everyone else at the same @company-domain. Returns id, name, lifecycle and which signal(s) matched for each result — A LIST, never the records themselves. USE THIS ONLY when you want candidates without loading anyone: 'how many clients have Group in the name', 'list everyone at this email domain', or to disambiguate when several clients match. IF THE QUESTION NAMES ONE CLIENT AND WANTS THEIR RECORDS, CALL find_client INSTEAD — it does this search and returns the full record in ONE call.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Company name, contact name, domain/URL in any format, project name, or email address (e.g. 'ABC', 'Suryadi', 'www.abc.com/', 'jane@abc.com').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "find_client",
    description:
      "PREFER THIS when a question names one client and you want their records. Searches exactly as search_clients does — company name, contact name, domain/URL in any format, project name, email, colleague's email, and any spelling of a name whether or not it has spaces, capitals or punctuation — and when the search resolves to a single client it returns that client's FULL record in the same call: contacts, websites, maintenance contracts with service-credit hours and credit_type, domain/hosting/SSL/CDN lines and recent tickets, starting with the same `summary` client_360 returns. If the search matches several clients it returns the list instead, and you should pick the right id and call client_360. Use search_clients directly only when you want the candidate list without loading anyone, e.g. 'how many clients have Group in the name'.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Company name, contact name, domain/URL in any format, project name, or email address. Spacing, capitals and punctuation do not matter.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "client_360",
    description:
      "Get everything Verz knows about one client: contacts, websites, maintenance contracts (each with service-credit hours and a credit_type of 'paid' or 'free'), domain/hosting/SSL/CDN lines and recent tickets. Starts with a `summary` giving the company name(s), the primary contact with email and phone, how many maintenance contracts are active vs expired, WHICH contract is current and when it ends, and the next service expiry date. Every maintenance contract also carries contract_status (active/expired/not started) and days_until_end — always state which are expired and which is live, with its date, rather than listing bare periods. Use the client id from search_clients.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients. An exact client name also works, but the uuid is preferred.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "website_360",
    /**
     * The domain-scoped twin of client_360, added because the two answer
     * genuinely different questions. "What does this company have" is not the
     * same as "is THIS site covered", and a client holding several domains
     * makes the second unanswerable from the first without a join the model has
     * to do in its head — 178 clients hold more than one site.
     */
    description:
      "Everything about ONE website: whether it is covered by a live maintenance contract and how many service-credit hours remain, its domain/hosting/SSL/CDN lines with expiry dates, its full contract history, the tickets raised about it, and the contacts (starred when their email domain matches the site). PREFER THIS over client_360 when the question is about a specific domain — 'is this covered', 'when does this site's hosting expire', 'do they have hours left for this fix'. Pass websiteId from search_clients' matching_sites, or pass domain to look it up.",
    parameters: {
      type: "object",
      properties: {
        websiteId: { type: "string", description: "The website's Supabase id (uuid). Preferred." },
        domain: {
          type: "string",
          description:
            "A domain to resolve instead, in any format. Returns a choice rather than guessing if more than one website row carries it.",
        },
      },
      required: [],
    },
  },
  {
    name: "client_tickets",
    /**
     * 16.F.20 — the tool `tickets`'s own system prompt used to say did not
     * exist: "There is no ticket-specific tool... you cannot search ticket
     * text across clients." client_360/find_client both cap ticket history
     * at 5 rows (client360.ts, human-sourced only — machine/monitor tickets
     * are 40% of the table and were making a "recent activity" list show no
     * activity, 16.0.7.2.2). This tool is per-client, not cross-client — the
     * gap actually named was "cannot see past a client's first 5 tickets",
     * not "cannot search ticket text everywhere"; the second is a bigger,
     * differently-scoped capability nobody has asked for.
     */
    description:
      "All of ONE client's Freshdesk tickets, beyond the 5 most recent client_360/find_client already include. Same human-only filter as those (monitoring/automated tickets excluded by default — pass include_machine to see them too). Returns subject, status, priority, category, dates and Verz's own AI-generated summary of each ticket, newest first. Use this when a question needs ticket HISTORY beyond a handful of recent ones — 'has this come up before', 'how many tickets has this client raised this year', 'what was the outcome last time'. For a client's most recent few tickets alongside their other records, client_360/find_client already have that; call this only when you need more.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients or find_client.",
        },
        status: {
          type: "string",
          description: "Optional filter: 'open', 'pending', 'resolved' or 'closed'. Omit for all statuses.",
        },
        category: {
          type: "string",
          description: "Optional filter, e.g. 'domain', 'ssl', 'bug', 'billing'. Omit for all categories.",
        },
        include_machine: {
          type: "boolean",
          description: "Include automated/monitoring tickets (uptime alerts, etc). Defaults to false — most questions mean tickets a person actually raised.",
        },
        limit: {
          type: "number",
          description: "Max rows to return. Defaults to 20, capped at 50.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "knowledge_search",
    description:
      "Search Verz's internal SOPs, troubleshooting guides and policy documents by keyword. Use this for 'how do we handle X' process questions, not for client-specific data.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to search for, e.g. 'cloudflare cache'.",
        },
      },
      required: ["query"],
    },
  },

  // ---- Cross-client tools -------------------------------------------------
  // Everything above answers about ONE client. These answer about the book of
  // business, which is what most renewal and reporting questions actually
  // need — and what the reasoner had to refuse before these existed.
  {
    name: "expiring_services",
    description:
      "List domains, hosting, SSL or CDN lines expiring across ALL clients in a given window — the answer to 'what's expiring this month', 'which SSLs lapse next week', 'what did we let expire'. Returns the client, domain, expiry date, days remaining, price and the renew note. Use a negative days_ahead to look at what ALREADY expired (e.g. -30 for the last month). The renew note is the best signal of where a renewal conversation stands — values like 'Renewed', 'No Reply', 'Reply No Renew' or 'To Renew' say what the team has already established. Each line carries `provenance`: which system the expiry date came from, how long ago it was synced, and whether it has been independently verified against the live certificate or domain registrar rather than only recorded in Lark (today, none have — say so if asked how confident a date is, rather than stating it as flatly certain). `window_provenance` says how many lines matched this window in total versus how many are actually listed here.",
    parameters: {
      type: "object",
      properties: {
        days_ahead: {
          type: "number",
          description: "Window in days from today. 30 = expiring within a month. Negative looks backwards at already-expired lines, e.g. -60.",
        },
        line_type: {
          type: "string",
          // 'maintenance' REMOVED 2026-08-29. It was offered here and it is a
          // wrong-answer generator: `v_service_expiry` holds exactly ONE
          // maintenance row out of 1,000, so "what maintenance is expiring"
          // answered through this tool returns 1 record while
          // `expiring_maintenance` covers the real 4,500+ contracts.
          //
          // The two descriptions also contradicted each other —
          // expiring_maintenance says "Different from expiring_services, which
          // covers domains/hosting/SSL" while this one accepted 'maintenance'.
          // One function per tool: this one is service lines, that one is
          // contracts.
          description:
            "Optional filter: 'domain', 'hosting', 'ssl' or 'cdn'. Omit for all. " +
            "For MAINTENANCE CONTRACTS use expiring_maintenance instead — they are not in this view.",
        },
        status: {
          type: "string",
          description: "Optional: 'Active' (still live, needs renewing) or 'Expired' (already lapsed). Omit for both.",
        },
      },
      required: ["days_ahead"],
    },
  },
  {
    name: "expiring_maintenance",
    description:
      "List MAINTENANCE CONTRACTS ending across all clients in a window, with service credits (man-hours) used and remaining and whether they are paid or free (credit_type), the platform (WordPress/Shopify/…), the hosting plan and the contact person. Use for 'whose maintenance is up for renewal', 'who has unused service credits', 'which contracts ended last quarter'. credit_type is 'paid' when the client bought the hours as a Service Credits record and 'free' when they came included in a maintenance package — say which, since a balance of bought hours and a balance of bundled hours mean different things. Different from expiring_services, which covers domains/hosting/SSL.",
    parameters: {
      type: "object",
      properties: {
        days_ahead: {
          type: "number",
          description: "Window in days from today. Negative looks at contracts that already ended.",
        },
        max_remaining_hours: {
          type: "number",
          description: "Optional: only contracts with at most this many service-credit hours left — finds clients about to run out.",
        },
        credit_type: {
          type: "string",
          description:
            "Optional: 'paid' for credits the client bought as a Service Credits (SC/CSC) record, 'free' for the hours included in a maintenance package. Use this rather than filtering on plan names — the plan called 'Website Maintenance (Free)' is unrelated to free credits.",
        },
      },
      required: ["days_ahead"],
    },
  },
  {
    name: "portfolio_summary",
    description:
      "Counts across the whole book of business for one dimension — 'how many clients are on Shopify', 'how many on Business 40 hosting', 'how many domains vs hosting lines', 'how many renewals are active vs expired'. Returns every bucket with its count, not a sample.",
    parameters: {
      type: "object",
      properties: {
        dimension: {
          type: "string",
          description:
            "One of: 'hosting_type' (hosting plan), 'project_type' (platform: WordPress/Shopify/Magento/…), 'plan_type' (maintenance package), 'line_type' (domain/hosting/ssl/cdn), 'renewal_status' (Active/Expired).",
        },
      },
      required: ["dimension"],
    },
  },
  /* ── THE SPECIALISTS (2026-08-29) ────────────────────────────────────────
   *
   * Rupash: "I need exactly one tool doing one thing." Each of these answers
   * ONE question about ONE client and returns only the columns that answer it.
   *
   * "Give me a complete overview of ABC" is now an ORCHESTRATION, not a tool:
   * the agent calls the several it needs, they run together (reasoner.ts
   * dispatches a round's calls in parallel), and it combines the results. The
   * model was measured emitting all six at once before these were written —
   * `npm run probe:parallel-tools`.
   *
   * `client_360` still exists alongside them, deliberately, until
   * `npm run compare:tools` shows which path is faster on real questions.
   * Deleting the working path before measuring the replacement is how a
   * "cleaner" architecture ships slower and nobody notices.
   */
  {
    name: "get_maintenance",
    description: "MAINTENANCE CONTRACTS for one client and nothing else: plan type, start and end dates, days until each ends, and the platform. NOT service credits (use get_service_credits), NOT hosting (use get_hosting). Use when the question is about contracts, cover, or renewal dates.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_service_credits",
    description: "SERVICE CREDITS (man-hours) for one client and nothing else: contracted, used and remaining, with credit_type 'paid' (bought as a Service Credits record) or 'free' (included in a package) — always say which, since a balance of bought hours and a balance of bundled hours mean different things. NOT contract dates (use get_maintenance).",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_domains",
    description: "DOMAIN REGISTRATIONS for one client and nothing else: the domain, registrar/provider, expiry date and days until it expires, status and any renewal note. NOT hosting and NOT SSL — they are separate tools.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_hosting",
    description: "HOSTING LINES for one client and nothing else: plan, provider, expiry date and days until expiry, status and renewal note. NOT the domain and NOT the certificate — separate tools.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_ssl",
    description: "SSL CERTIFICATES for one client and nothing else: which certificates are on file, their expiry dates and days remaining. Recorded dates, not a live check — use live_site_check to verify against the real certificate.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_cdn",
    description: "CDN / Cloudflare LINES for one client and nothing else, with expiry and status.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_contacts",
    description: "CONTACTS for one client and nothing else: name, email, phone, role, which is primary, and whether the person is Verz staff rather than the client's own.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "get_websites",
    description: "WEBSITES for one client and nothing else: each domain, its technology, and its derived site_status — the correct answer to whether a given site is still covered.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "live_site_check",
    description:
      "Check a website AS IT IS RIGHT NOW rather than as our records describe it: whether it loads, its HTTP status, the SSL certificate the server actually presents (issuer, real expiry date, days remaining), and DNS. Use this whenever somebody asks whether a site is up or down, whether SSL is 'really' expiring, or when an answer from our records would matter enough to be worth confirming. IMPORTANT: our recorded expiry dates come from a Lark row a human typed, so they can be stale in BOTH directions — a certificate renewed without the record being updated, or a record marked renewed when the certificate was not. If a recorded SSL expiry is known, pass it as `recorded_expiry` and the result will say plainly whether the two agree. Read-only: it loads the page and reads the certificate, and changes nothing.",
    parameters: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "Domain or URL in any format, e.g. 'abc.com', 'https://www.abc.com/'.",
        },
        recorded_expiry: {
          type: "string",
          description:
            "Optional. The SSL expiry date we have on file (YYYY-MM-DD), so the answer can flag disagreement between the record and the live certificate.",
        },
      },
      required: ["domain"],
    },
  },
];

export async function executeBrainTool(
  supabase: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
  /**
   * The asker's capabilities, for FIELD-level gating.
   *
   * Tool-level filtering (lib/brain/access.ts) covers capabilities that map
   * onto a whole tool. Money does not: it is a few fields inside client_360,
   * sitting next to contacts and websites that everyone should see, so
   * removing the tool would take the entire client record away in order to
   * hide three numbers.
   *
   * Undefined means no filtering — service callers, and allow_all mode.
   *
   * `CapabilitySet` (16.F.14), not a bare `Set<string>`. This function's own
   * parameter list was never the swap risk — `identity` below is a
   * differently-shaped object, not a second Set — the risk was at the CALL
   * SITE: every real caller here reads `security.capabilities` off a
   * `SecurityContext`, and before branding that was the same runtime type as
   * `security.allowedTools` sitting right beside it. Typing this parameter
   * `CapabilitySet` closes that at the boundary this function itself
   * controls: a caller that reaches for the wrong field now gets a type
   * error here, not just at whichever other branded call site it happened to
   * flow through first.
   */
  capabilities?: CapabilitySet,
  /**
   * 16.B.14 — the asker's own identity, for ROW-level ABAC. A different axis
   * from `capabilities`: that answers "which fields", this answers "which
   * records" (16.B.14.2 — rows first, fields second).
   *
   * Optional and additive, so every existing call site (reasoner.ts,
   * unmodified) omits it and gets exactly today's unscoped behaviour —
   * `getClient360` treats a missing employeeId identically to before this
   * parameter existed.
   *
   * NOT YET POPULATED FROM A LIVE QUESTION. `ReasonerRequest` carries no
   * employee id today, and threading one through reasoner.ts and
   * app/api/brain/ask/route.ts is outside this lane's file ownership — the
   * exact gap 0126 already documented for search_knowledge's p_employee_id
   * ("no caller passes an identity yet ... one line in each of three files
   * this lane may not edit"). The mechanism itself is real and is proven
   * directly, bypassing the reasoner, in scripts/pm-scope-probe.mjs.
   */
  identity?: { employeeId?: string | null },
  /**
   * 16.A.7 — which request this call belongs to, and where to report back if
   * a result was served from a prefetch rather than a fresh lookup.
   *
   * Optional and additive: every call site that omits it (every eval, every
   * script, and every call in this file before this parameter existed) gets
   * exactly today's behaviour — `consumePrefetch(undefined, …)` below returns
   * a miss unconditionally, so the case body runs its queries exactly as it
   * always has.
   */
  requestContext?: { conversationId?: string | null; telemetry?: { prefetchServed?: boolean } }
): Promise<unknown> {
  switch (name) {
    case "search_clients": {
      const rawQuery = String(args.query ?? "").trim();
      if (!rawQuery) return { matches: [] };

      // 16.A.7 — a prefetch fired at request start, before the model decided
      // anything, may already have this exact answer. Checked BEFORE any of
      // the queries below run, and returning here skips them entirely: the
      // stored value is the COMPLETE result of a prior full run through this
      // same case body (lifecycle resolved, matching_sites attached, note
      // included), not a partial one that still needs enriching.
      const prefetched = await consumePrefetch(requestContext?.conversationId, rawQuery);
      if (prefetched.hit) {
        if (requestContext?.telemetry) requestContext.telemetry.prefetchServed = true;
        return prefetched.result;
      }

      type ClientRow = { id: string; name: string; status: string };
      const seen = new Map<string, ClientRow & { matched_via: string[] }>();
      const addMatch = (client: ClientRow | null | undefined, via: string) => {
        if (!client?.id) return;
        const existing = seen.get(client.id);
        if (existing) {
          if (!existing.matched_via.includes(via)) existing.matched_via.push(via);
        } else {
          seen.set(client.id, { ...client, matched_via: [via] });
        }
      };

      // Domains arrive in every combination staff actually type — with or
      // without https://, www., a trailing slash. `websites.domain` is a
      // generated column holding the canonical bare hostname (migration
      // 0009), so the stored side is already normalized; normalize the
      // query the same way and the two meet in the middle.
      // maintenance_plans.project_url has no such column, so that one still
      // needs a substring match against the raw value.
      const looksLikeDomain = /\./.test(rawQuery) && !rawQuery.includes("@");
      // 16.A.7 factored this exact chain out to prefetch-candidates.ts's
      // stripToBareDomain, so the prefetch's own domain-token extraction and
      // this whole-string case cannot drift apart on what counts as "the
      // same domain" — zero behaviour change here, same chain, same order.
      const bareDomain = looksLikeDomain ? stripToBareDomain(rawQuery) : null;
      const emailMatch = rawQuery.match(/^[^\s@]+@([^\s@]+\.[^\s@]+)$/);
      const emailDomain = emailMatch ? emailMatch[1].toLowerCase() : null;

      /**
       * VERZ'S OWN DOMAIN IS NEVER EVIDENCE OF WHICH CLIENT THIS IS.
       *
       * The mail-domain branches below read "people at this address work for
       * this company", which holds for a client's own domain and never for
       * ours: Verz staff are recorded as the contact on client records, so
       * hou@verzdesign.com sits on six unrelated clients and henry@ on four.
       * Searching verzdesign.com returned 14 clients, 10 of them nothing to do
       * with Verz. Same rule the Freshdesk sync already applies via
       * INFRA_DOMAINS, and for the same reason.
       *
       * The WEBSITE branch is untouched — verzdesign.com is genuinely a Verz
       * website, so Verz's own record is still found through the domain it owns.
       */
      const mailDomainIsOurs = isVerzOwnDomain(bareDomain) || isVerzOwnDomain(emailDomain);

      // A COMPANY NAME IS OFTEN ITS DOMAIN WITH THE SPACES TAKEN OUT.
      //
      // Found by reading a trace, not by reasoning: someone asked about "Sree
      // Narayana Mission" and MIRA tried five searches and gave up — while
      // `sreenarayanamission.org` sat in `websites` the whole time. The client
      // record is named "Nishani" (Laravel's client_name is a contact person,
      // the pattern this project already knows about), the contacts are at
      // @snm.org.sg, and the project is filed as "Sree SNM". Not one of those
      // contains the words the asker actually used. The domain did.
      //
      // So a query with the spaces removed is tried against the canonical
      // domain — but ONLY when it had spaces in the first place, and that
      // restriction is load-bearing rather than tidiness. Measured against the
      // real 3,583 websites: `%group%` and `%asia%` each match 60+, so a single
      // common word would flood the result with unrelated clients, and a search
      // that returns forty clients is its own kind of no answer. Multi-word is
      // what makes this a company NAME rather than a fragment — and a single
      // word is already covered four other ways (client name, contact name,
      // project name, former name).
      //
      // Five characters is still the floor on top of that, and `.limit(15)`
      // remains the backstop.
      const multiWord = /\s/.test(rawQuery.trim());
      const despaced =
        looksLikeDomain || rawQuery.includes("@") || !multiWord
          ? null
          : rawQuery.toLowerCase().replace(/[^a-z0-9]/g, "");
      const nameAsDomain = despaced && despaced.length >= 5 ? despaced : null;

      // Supabase's query builder is a PromiseLike, not a real Promise (no
      // .catch/.finally), so Promise.all rejects it outright — this helper
      // both normalizes that and gives every branch below one shared shape.
      // `any` on the row/data types matches the rest of this file's existing
      // approach (see the original byWebsite cast this replaced): without a
      // generated Database schema, supabase-js can't infer that a `!inner`
      // embed of a to-one relation is a single object, not an array.
      function runMatch(
        builder: PromiseLike<{ data: any[] | null }>,
        pick: (row: any) => ClientRow | null | undefined,
        via: string
      ): Promise<void> {
        return Promise.resolve(builder).then(({ data }) => {
          for (const row of data ?? []) addMatch(pick(row), via);
        });
      }

      const queries: Array<Promise<void>> = [
        // Company name, full or short — also catches the cases where
        // Laravel's client_name is actually a contact person's name.
        runMatch(
          supabase.from("clients").select("id, name, status").ilike("name", `%${rawQuery}%`).limit(15),
          (c: ClientRow) => c,
          "client_name"
        ),
        // Contact person's name.
        runMatch(
          supabase
            .from("contacts")
            .select("full_name, clients!inner(id, name, status)")
            .ilike("full_name", `%${rawQuery}%`)
            .limit(15),
          (c: { clients: ClientRow }) => c.clients,
          "contact_name"
        ),
        // Project name — often the company name, sometimes differs from
        // both clients.name and websites.name since Laravel denormalizes it.
        runMatch(
          supabase
            .from("maintenance_plans")
            .select("project_name, clients!inner(id, name, status)")
            .ilike("project_name", `%${rawQuery}%`)
            .limit(15),
          (p: { clients: ClientRow }) => p.clients,
          "project_name"
        ),
        // Former names of clients that were merged into another record.
        // Essential, not a nicety: when a duplicate is folded into the row
        // that holds the data, the surviving row often keeps a person's
        // name (Laravel filed "Michelle" against several companies'
        // websites), so the company name would otherwise become
        // unsearchable the moment the duplicate was removed.
        runMatch(
          supabase
            .from("client_aliases")
            .select("alias, clients!inner(id, name, status)")
            .ilike("alias", `%${rawQuery}%`)
            .limit(15),
          (a: { clients: ClientRow }) => a.clients,
          "former_name"
        ),
      ];

      // ---- SPACING, CASE AND PUNCTUATION MUST NOT DECIDE WHETHER A CLIENT
      // EXISTS (migration 0057) -------------------------------------------
      //
      // Rupash asked MIRA about "CareCorner" and was told nothing was on file.
      // The client is there; only "Care Corner", with the space, found it.
      //
      // The half-fix above is what hid this. `nameAsDomain` de-spaces a
      // MULTI-WORD query so "Care Corner" reaches the domain carecorner.org.sg,
      // and that made the de-spacing problem look handled. It only ever ran one
      // way: a single-word query was passed through untouched, so
      // `ilike '%CareCorner%'` was compared against the stored text "Care
      // Corner" and could not match. **One direction of a two-way problem reads
      // as solved until somebody types it the other way round.**
      //
      // These four run the query through the SAME function the stored columns
      // are generated by, so the two meet in the middle instead of one being
      // bent toward the other. That covers every combination at once —
      // "CareCorner" finds "Care Corner", "Care Corner" finds "CareCorner",
      // and "CARE-CORNER" finds both.
      //
      // Deliberately UNCONDITIONAL, unlike nameAsDomain. The multi-word guard
      // there exists because a bare common word matched against 3,583 DOMAINS
      // floods the result ("%group%" hits 60+). These match against name
      // columns with the same 15-row cap the plain ilike already has, so a
      // one-word query is no more dangerous here than it already was.
      const searchableQuery = rawQuery.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (searchableQuery.length >= 3) {
        const like = `%${searchableQuery}%`;
        queries.push(
          runMatch(
            supabase.from("clients").select("id, name, status").ilike("name_searchable", like).limit(15),
            (c: ClientRow) => c,
            "client_name_despaced"
          ),
          runMatch(
            supabase
              .from("maintenance_plans")
              .select("project_name, clients!inner(id, name, status)")
              .ilike("project_name_searchable", like)
              .limit(15),
            (p: { clients: ClientRow }) => p.clients,
            "project_name_despaced"
          ),
          runMatch(
            supabase
              .from("contacts")
              .select("full_name, clients!inner(id, name, status)")
              .ilike("full_name_searchable", like)
              .limit(15),
            (c: { clients: ClientRow }) => c.clients,
            "contact_name_despaced"
          ),
          runMatch(
            supabase
              .from("client_aliases")
              .select("alias, clients!inner(id, name, status)")
              .ilike("alias_searchable", like)
              .limit(15),
            (a: { clients: ClientRow }) => a.clients,
            "former_name_despaced"
          )
        );
      }

      if (bareDomain && !mailDomainIsOurs) {
        queries.push(
          runMatch(
            supabase
              .from("websites")
              .select("domain, clients!inner(id, name, status)")
              .ilike("domain", `%${bareDomain}%`)
              .limit(15),
            (w: { clients: ClientRow }) => w.clients,
            "website_url"
          ),
          runMatch(
            supabase
              .from("maintenance_plans")
              .select("project_url, clients!inner(id, name, status)")
              .ilike("project_url", `%${bareDomain}%`)
              .limit(15),
            (p: { clients: ClientRow }) => p.clients,
            "project_url"
          ),
          // A BARE DOMAIN IS ALSO AN EMAIL DOMAIN — the other half of the same
          // trace. MIRA guessed "snm.org.sg", which was exactly right: three of
          // that client's contacts are at @snm.org.sg. It found nothing,
          // because the email branch below only fires on a full address or
          // something containing "@", and a domain on its own only ever looked
          // at websites and project urls.
          //
          // Typing the organisation's email domain is one of the most natural
          // things to type when you know who they are and not what their
          // website is, and it was the one shape that found nothing at all.
          runMatch(
            supabase
              .from("contacts")
              .select("email, clients!inner(id, name, status)")
              .ilike("email", `%@${bareDomain}%`)
              .limit(20),
            (c: { clients: ClientRow }) => c.clients,
            "contact_email_domain"
          )
        );
      }

      if (nameAsDomain) {
        queries.push(
          runMatch(
            supabase
              .from("websites")
              .select("domain, clients!inner(id, name, status)")
              .ilike("domain", `%${nameAsDomain}%`)
              .limit(15),
            (w: { clients: ClientRow }) => w.clients,
            "name_as_domain"
          )
        );
      }

      if (emailDomain && !mailDomainIsOurs) {
        // One query covers both a direct email lookup and "client
        // colleagues" — anyone else at the same @company-domain — since
        // staff commonly search by a colleague's address rather than the
        // POC's own.
        queries.push(
          runMatch(
            supabase
              .from("contacts")
              .select("email, clients!inner(id, name, status)")
              .ilike("email", `%@${emailDomain}%`)
              .limit(20),
            (c: { clients: ClientRow }) => c.clients,
            "contact_email_or_colleague"
          )
        );
      } else if (rawQuery.includes("@")) {
        queries.push(
          runMatch(
            supabase
              .from("contacts")
              .select("email, clients!inner(id, name, status)")
              .ilike("email", `%${rawQuery}%`)
              .limit(15),
            (c: { clients: ClientRow }) => c.clients,
            "contact_email"
          )
        );
      }

      await Promise.all(queries);
      const matches = Array.from(seen.values());

      /**
       * WHICH SITE MATCHED, not just which client.
       *
       * A domain query used to return the owning client and stop, leaving the
       * asker one level above what they typed: a client with four domains gave
       * back four domains' worth of records when they had named one. Attaching
       * the specific website lets the model call `website_360` on the right
       * site instead of reasoning across all of them.
       *
       * Matched against `websites.domain`, the generated canonical column, so
       * this agrees with what the syncs key on rather than with `primary_url`,
       * which holds every format at once.
       */
      /**
       * THE CANDIDATE LIST CARRIED THE STALE STATUS TOO.
       *
       * Every branch above embeds `clients(id, name, status)`, so a search
       * returned `status: "active"` for clients whose last contract lapsed
       * years ago — the same defect fixed in client_360, leaking through the
       * screen before it. Fixing one surface and not the other is how the
       * console and the assistant come to disagree about whether a company is
       * still a client.
       *
       * Replaced, not supplemented: a row carrying both `status: "active"` and
       * `lifecycle: "lapsed"` invites the model to quote the one that reads
       * more definite.
       */
      if (matches.length) {
        // ERROR CHECKED (13.6.5). A swallowed error leaves the map empty and
        // every match falls to `"no_dated_records"` below — so a failed read
        // would report every client in a search result as having no history,
        // which is a claim rather than an absence. The status column has
        // already been deleted by then, so there is nothing to fall back to.
        const { data: rollups, error: rollupsError } = await supabase
          .from("v_client_rollup")
          .select("client_id, lifecycle")
          .in("client_id", matches.map((m) => m.id));
        if (rollupsError) {
          console.error("[search_clients] could not read v_client_rollup", rollupsError.message);
          return { error: `could not resolve client lifecycle: ${rollupsError.message}` };
        }
        const lifecycleById = new Map((rollups ?? []).map((r) => [r.client_id, r.lifecycle]));
        for (const m of matches) {
          const row = m as Record<string, unknown>;
          delete row.status;
          row.lifecycle = lifecycleById.get(m.id) ?? "no_dated_records";
        }
      }

      if (matches.length) {
        const { data: siteHits } = await supabase
          .from("websites")
          .select("id, domain, client_id")
          .in("client_id", matches.map((m) => m.id))
          .ilike("domain", `%${rawQuery.toLowerCase()}%`)
          .limit(60);
        if (siteHits?.length) {
          const byClient = new Map<string, Array<{ website_id: string; domain: string }>>();
          for (const w of siteHits) {
            if (!w.client_id || !w.domain) continue;
            if (!byClient.has(w.client_id)) byClient.set(w.client_id, []);
            byClient.get(w.client_id)!.push({ website_id: w.id, domain: w.domain });
          }
          for (const m of matches) {
            const hits = byClient.get(m.id);
            if (hits?.length) (m as Record<string, unknown>).matching_sites = hits;
          }
        }
      }

      // EXPLAIN A DOMAIN MATCH, OR IT GETS THROWN AWAY.
      //
      // Caught on the very run that verified the domain matching above: asked
      // "which client is Sree Narayana", the search correctly returned the
      // client — and the answer said *"the closest search result was a
      // different client (Nishani), but that's not the name you asked for."*
      // The tool did its job and the model discarded the result, because a
      // client record named after a contact person looks like a wrong match
      // when you do not know that is how Laravel files them.
      //
      // The fact lives here, next to the data it explains, rather than in the
      // system prompt: it is only true of THIS tool's results, and only when a
      // domain or email signal is what produced them. A global prompt line
      // would be asserted on every answer including the ones where it is
      // irrelevant.
      const viaIdentity = matches.some((m) =>
        m.matched_via.some((v) =>
          ["website_url", "name_as_domain", "contact_email_domain", "contact_email_or_colleague", "project_url"].includes(v)
        )
      );
      const note = viaIdentity
        ? "matched_via says which signal found each client. A match on a domain or an email address is STRONG evidence even when the client's name looks unrelated to the query — Verz's records frequently store a contact person's name (\"Nishani\", \"Michelle\") where the company name would be expected, and the company name may only appear on the website, the project name or a former name. Do not discard such a match for looking wrong; report the client and say which signal matched."
        : undefined;

      return note ? { matches, note } : { matches };
    }

    // ---- Search and load in ONE round trip -------------------------------
    //
    // Measured 2026-08-17: the database is 4% of a question's 30 seconds and
    // the model is the other 96%, spread across sequential round trips. Almost
    // every "tell me about client X" question ran search_clients and then
    // client_360 in a fixed order, so making the model ASK TWICE cost a whole
    // round trip — about 7 seconds — to learn something we already knew it
    // would want. It also cost a second full resend of the conversation, so
    // this is cheaper as well as faster.
    //
    // ONLY AUTO-LOADS ON A SINGLE MATCH, deliberately. With several candidates,
    // loading the first would be picking a client on the model's behalf on the
    // strength of match order — and this system's whole history of pain is
    // things quietly deciding which company a record belongs to. Several
    // matches returns the list, exactly as before, and costs nothing extra.
    //
    // search_clients stays exported and usable: "how many clients have Group in
    // the name" wants candidates, not forty full records.
    case "find_client": {
      const query = String(args.query ?? "").trim();
      if (!query) return { matches: [], note: "query is required" };

      // 16.A.7 — forwarded so a prefetch fired for the RAW question can still
      // be found when the model reaches it through find_client rather than
      // calling search_clients directly, which is the common case per
      // tools.ts's own tool description ("PREFER THIS when a question names
      // one client").
      const search = (await executeBrainTool(
        supabase,
        "search_clients",
        { query },
        capabilities,
        undefined,
        requestContext
      )) as {
        matches?: Array<{ id: string; name: string; status: string; matched_via: string[] }>;
      };
      const matches = search.matches ?? [];

      if (matches.length === 0) return { matches: [] };
      if (matches.length > 1) {
        return {
          matches,
          note: `${matches.length} clients match "${query}". Pick the right id and call client_360 — no record was loaded because choosing between them is yours to do, not mine.`,
        };
      }

      const record = await executeBrainTool(
        supabase,
        "client_360",
        { clientId: matches[0].id },
        capabilities,
        identity
      );
      if ((record as { error?: string }).error) return { matched: matches[0], ...(record as object) };
      return { matched: matches[0], ...(record as object) };
    }

    case "client_360": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      const result = await getClient360(supabase, clientId, { employeeId: identity?.employeeId ?? null });
      if (!result) return { error: "Client not found" };

      // Undefined capabilities means unfiltered, which is what service
      // callers and allow_all mode get — nothing changes for n8n or the evals.
      const canSeeMoney = !capabilities || capabilities.has("client.money");
      const { data, note } = redactMoney(result as Record<string, unknown>, canSeeMoney);
      return note ? { ...data, access_note: note } : data;
    }

    case "website_360": {
      let websiteId = String(args.websiteId ?? "").trim();

      if (!websiteId) {
        const domain = String(args.domain ?? "").trim();
        if (!domain) return { error: "websiteId or domain is required" };
        const hits = await findWebsitesByDomain(supabase, domain);
        if (hits.length === 0) return { matches: [], note: `No website on record for "${domain}".` };
        // 18 domains genuinely carry more than one website row. Picking the
        // first would hide the other and quietly answer about the wrong record,
        // which is the whole class of bug this system keeps paying for.
        if (hits.length > 1) {
          return {
            matches: hits.map((w) => ({ websiteId: w.id, domain: w.domain, client: (w as { clients?: { name?: string } }).clients?.name })),
            note: `${hits.length} website records carry this domain. Pick one by websiteId and call website_360 again; do not assume they are the same site.`,
          };
        }
        websiteId = hits[0].id;
      }

      const site = await getWebsite360(supabase, websiteId);
      if (!site) return { error: "Website not found" };

      // Same redaction as client_360: the walk covers whatever this returns,
      // including the nested `maintenance` rows that carry contract_value.
      // `hours_remaining` in `coverage` is NOT money and stays visible.
      const canSee = !capabilities || capabilities.has("client.money");
      const { data, note } = redactMoney(site as unknown as Record<string, unknown>, canSee);
      return note ? { ...data, access_note: note } : data;
    }

    case "knowledge_search": {
      const query = String(args.query ?? "").trim();
      if (!query) return { documents: [] };

      // Goes through the same search_knowledge() function as the Dify
      // retrieval endpoint (migrations 0022-0024), deliberately: two callers
      // ranking the same corpus differently is how one question starts
      // getting two answers depending on which door it came in through.
      //
      // It replaced two `ilike '%query%'` scans, which returned matches in no
      // particular order and — being substring matches — could not say which
      // of them was actually more relevant. Full-text also handles the
      // stemming those missed ("expiring" finding "expire").
      const { data, error } = await supabase.rpc("search_knowledge", {
        search_query: query,
        match_count: 5,
      });

      if (error) {
        console.error("[knowledge_search] failed", error);
        return { error: "Knowledge search failed" };
      }

      return {
        documents: (data ?? []).map(
          (d: {
            document_id: string;
            doc_type: string | null;
            title: string;
            content: string;
            tags: string[] | null;
            score: number;
            source: string | null;
            source_url: string | null;
          }) => ({
            id: d.document_id,
            doc_type: d.doc_type,
            title: d.title,
            content: d.content,
            tags: d.tags,
            // WHERE THIS SOP CAME FROM. `search_knowledge` has returned both
            // columns since 0126 and this mapper dropped them, so the Lark Wiki
            // node URL — the one citation in this whole system that a colleague
            // can actually click — was fetched from the database on every SOP
            // question and discarded one line before the model saw it.
            //
            // The Dify-facing endpoint (app/api/knowledge/retrieval/route.ts)
            // has been passing source_url through the entire time, so MIRA was
            // the only consumer that could not tell you where an SOP lived.
            source: d.source,
            source_url: d.source_url,
            // Lexical relevance, not similarity — low absolute values are
            // normal. Exposed so the reasoner can tell a strong match from a
            // single incidental word hit.
            relevance: Number(d.score.toFixed(4)),
          })
        ),
      };
    }

    case "client_tickets": {
      const clientId = String(args.clientId ?? "").trim();
      if (!clientId) return { error: "clientId is required" };

      const limit = Math.min(Math.max(Number(args.limit ?? 20) || 20, 1), 50);
      const includeMachine = args.include_machine === true;

      let query = supabase
        .from("tickets")
        .select("id, freshdesk_ticket_id, subject, status, priority, category, created_at, resolved_at, ai_summary")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false })
        .limit(limit);

      // Same filter client360.ts's own ticket fetch applies, for the same
      // reason (16.0.7.2.2): 40% of this table is automated monitoring mail,
      // and a history request answered with five copies of "Monitor is UP"
      // is a request that found nothing while looking like it found plenty.
      if (!includeMachine) query = query.eq("source_class", "human");

      const status = String(args.status ?? "").trim();
      if (status) query = query.eq("status", status);
      const category = String(args.category ?? "").trim();
      if (category) query = query.eq("category", category);

      const { data, error } = await query;
      if (error) {
        console.error("[client_tickets] failed", error);
        return { error: "Ticket lookup failed" };
      }

      return {
        tickets: data ?? [],
        count: (data ?? []).length,
        // Honest about the cap, the same discipline expiring_services'
        // window_provenance already applies: a caller that hit the limit
        // should know there may be more, not read "20" as "all of them".
        note: (data ?? []).length === limit ? `Showing the ${limit} most recent — there may be more.` : undefined,
      };
    }

    case "expiring_services": {
      const daysAhead = Number(args.days_ahead ?? 30);
      if (!Number.isFinite(daysAhead)) return { error: "days_ahead must be a number" };

      // A negative window means "already expired", so the bounds swap. Doing
      // this explicitly beats asking callers to order the range correctly.
      const lo = Math.min(0, daysAhead);
      const hi = Math.max(0, daysAhead);

      let q = supabase
        .from("v_service_expiry")
        .select(
          // id, synced_at, verified_at added 16.B.5 (migration 0137) — the
          // per-line citation below needs a record to point at and a
          // timestamp to say how fresh it is; neither reached this tool
          // before the view itself carried them.
          "id, client_name, line_type, domain, description, provider, expires_at, days_until_expiry, status, renew_note, price, currency, synced_at, verified_at"
        )
        .gte("days_until_expiry", lo)
        .lte("days_until_expiry", hi)
        .order("days_until_expiry", { ascending: true })
        // Capped so a wide window can't return thousands of rows into a
        // prompt. total_matching below reports the real number so the answer
        // can say "showing 100 of 524" rather than implying 100 is all.
        .limit(100);

      if (args.line_type) q = q.eq("line_type", String(args.line_type));
      if (args.status) q = q.eq("status", String(args.status));

      const { data, error } = await q;
      if (error) return { error: error.message };

      // 16.B.5 — loaded once per call, not once per row: truth_tiers/
      // truth_origins/truth_facts together are 36 rows today, and every line
      // below shares the one declaration rather than re-querying it per row.
      // Failure degrades to "no authority citation" (client360.ts's own
      // precedent for getRowScope) rather than failing the whole tool over a
      // feature the tool worked without until now.
      let truth: TruthDeclaration | null = null;
      try {
        // loadTruth wants `.select()` to return a real Promise; Supabase's
        // query builder is only PromiseLike (no .catch/.finally — the same
        // quirk runMatch() above normalizes for the same reason).
        truth = await loadTruth({
          from: (t: string) => ({
            select: (c: string) => Promise.resolve(supabase.from(t).select(c)),
          }),
        });
      } catch (truthError) {
        console.error("[expiring_services] loadTruth failed, continuing without authority citations", truthError);
      }

      /**
       * THE COVERAGE SCAN, AND WHY IT REPLACED THE COUNT QUERY (16.A.9).
       *
       * This is the tool behind the measured defect: "17,264 expiring in the
       * next 30 days" was the sum of every price in that window and covered 51
       * of 176 lines, with nothing in the result to say so.
       *
       * TWO DENOMINATORS WERE MISSING, NOT ONE. The old code capped `services`
       * at 100 and reported `total_matching` from a separate exact count, which
       * covers the truncation — but any total a caller computes from the
       * returned rows is over at most 100 of them, and NOTHING said how many of
       * those carried a price. So the scan runs over every matching row and
       * `total_matching` now comes from its length: one query answers both
       * questions, and the count and the aggregate cannot disagree, which is
       * the failure this codebase keeps paying for.
       *
       * BOUNDED BY THE DATA, not by the argument. `v_service_expiry` holds
       * 2,920 dated live lines in total, so however wide a window the model
       * asks for, this is at most three pages of a two-column select. Paginated
       * with `.range()` because a plain `.select()` silently caps at 1,000, and
       * ordered so the pages cannot overlap or skip.
       *
       * `error` IS CHECKED ON EVERY PAGE. The count query it replaces did not
       * check its own — PostgREST returns an error rather than a partial result
       * for a bad column name, and an unchecked error reads exactly like "no
       * rows", which is four bugs in one day of this repo's history.
       */
      const scan: Array<Record<string, unknown>> = [];
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        let scanQ = supabase
          .from("v_service_expiry")
          .select("price, currency")
          .gte("days_until_expiry", lo)
          .lte("days_until_expiry", hi)
          .order("id", { ascending: true })
          .range(from, from + PAGE - 1);
        if (args.line_type) scanQ = scanQ.eq("line_type", String(args.line_type));
        if (args.status) scanQ = scanQ.eq("status", String(args.status));
        const { data: page, error: scanError } = await scanQ;
        if (scanError) return { error: scanError.message };
        scan.push(...(page ?? []));
        if (!page || page.length < PAGE) break;
      }

      const windowWords =
        daysAhead >= 0
          ? `service lines expiring in the next ${daysAhead} days`
          : `service lines that expired in the last ${Math.abs(daysAhead)} days`;
      const filterWords =
        (args.line_type ? `, ${String(args.line_type)} only` : "") +
        (args.status ? `, status ${String(args.status)}` : "");

      /**
       * THIS TOOL WAS NEVER REDACTED, AND 112 OF 126 PEOPLE CAN CALL IT.
       *
       * Found while adding the aggregate above, by running the real tool as an
       * asker without `client.money` and reading the rows rather than assuming
       * the gate covered it. `expiring_services` and `expiring_maintenance` are
       * gated on the `renewals` capability (0029, `assistant_tools` →
       * `permissions.capability_key`), which `staff` and `viewer` both hold and
       * neither pairs with `client.money`. `staff` is the default role for the
       * Lark directory sync: 112 of the 126 synced people sit on it.
       *
       * So every one of them could ask "what's expiring this month" and get
       * `price` and `currency` on every row — the same shape as the 2026-08-18
       * leak through `hosting`, in the two tools nobody had applied
       * `redactMoney` to at all. `client_360` and `website_360` both do.
       *
       * It is fixed HERE rather than reported onward because the covered total
       * added above is a SUM of exactly those prices: shipping it without this
       * would turn a row-level leak into a row-level leak plus a headline
       * figure. The coverage counts survive — see the argument in redact.ts.
       */
      const canSeeRenewalMoney = !capabilities || capabilities.has("client.money");

      // 16.B.5 — each line cited: which system it came from, how long ago
      // that was written, and whether the declared authority for THIS
      // line_type (tls_certificate for ssl, registrar for domain) actually
      // has an independent check on file, or this is Lark's figure standing
      // in for one. See lib/brain/provenance.ts's header for why that
      // distinction is not decorative — measured today, it is every SSL and
      // domain line in the database.
      const servicesWithProvenance = (data ?? []).map((line) => ({
        ...line,
        provenance: cite({
          value: line.expires_at,
          table: "service_lines",
          id: (line as { id?: string | null }).id ?? null,
          sourceKey: "lark_base",
          retrievedAtField: line.verified_at ? "verified_at" : "synced_at",
          retrievedAt: line.verified_at ?? line.synced_at ?? null,
          entity: "service_lines",
          field: "expires_at",
          qualifier: qualifier("line_type", String(line.line_type ?? "")),
          truth,
        }),
      }));

      const servicesPayload = {
        window_days: daysAhead,
        total_matching: scan.length,
        returned: data?.length ?? 0,
        /**
         * The renewal value of this window, carrying its own denominator. It
         * is computed over ALL `total_matching` rows, not the up-to-100 in
         * `services` — a total over the page would be a third wrong number.
         */
        recorded_value: coveredTotal(windowWords + filterWords, scan, "price"),
        /**
         * 16.B.5 — the count-shaped sibling of `recorded_value` above: how
         * many of the `total_matching` lines are actually in `services`
         * versus cut off by the 100-row cap, with up to 20 of their ids so
         * the figure is checkable rather than merely asserted. `coveredTotal`
         * sums money; this counts rows — see provenance.ts for why they are
         * two shapes, not one.
         */
        window_provenance: denominatedCount({
          ofWhat: windowWords + filterWords,
          matching: data ?? [],
          population: scan.length,
          table: "service_lines",
          sourceKey: "lark_base",
          truth,
          recordCap: 20,
          retrievedAtField: "synced_at",
        }),
        services: servicesWithProvenance,
        note: "Lark's reminder-tracking columns were deleted at source on 2026-08-15, so there is no longer a record of which reminders were sent. Use renew_note ('Renewed', 'No Reply', 'Reply No Renew', 'To Renew') to judge where a conversation stands.",
      };
      const servicesSafe = redactMoney(servicesPayload, canSeeRenewalMoney);
      return servicesSafe.note
        ? { ...servicesSafe.data, access_note: servicesSafe.note }
        : servicesSafe.data;
    }

    case "expiring_maintenance": {
      const daysAhead = Number(args.days_ahead ?? 30);
      if (!Number.isFinite(daysAhead)) return { error: "days_ahead must be a number" };
      const lo = Math.min(0, daysAhead);
      const hi = Math.max(0, daysAhead);

      let q = supabase
        .from("v_maintenance_expiry")
        .select(
          // contracted_man_hours, not total_man_hours — migration 0026. The
          // view stopped exposing the latter because it is populated on 75 of
          // 4,537 rows, and quoting it as the total produced "5 hours left of
          // 0". Selecting a column PostgREST cannot find fails the whole
          // query, so this had to move with the view.
          "client_name, project_name, domain, plan_type, credit_type, project_type, hosting_type, hosted_by_verz, start_date, end_date, days_until_end, contracted_man_hours, used_man_hours, bal_man_hours, contact_name, contact_email, maintenance_value"
        )
        .gte("days_until_end", lo)
        .lte("days_until_end", hi)
        .order("days_until_end", { ascending: true })
        .limit(100);

      // 'paid' vs 'free' comes from the record's type, never from the plan
      // name — "Website Maintenance (Free)" is a plan called Free and has
      // nothing to do with free service credits. Filtering here means the
      // reasoner cannot get that wrong by pattern-matching a title.
      if (args.credit_type != null) {
        const ct = String(args.credit_type).toLowerCase();
        if (ct === "paid" || ct === "free") q = q.eq("credit_type", ct);
      }

      if (args.max_remaining_hours != null) {
        q = q.lte("bal_man_hours", Number(args.max_remaining_hours));
      }

      const { data, error } = await q;
      if (error) return { error: error.message };

      /**
       * SAME SCAN, AND THIS TOOL WAS MISSING A DENOMINATOR THE OTHER ONE HAD.
       *
       * `expiring_services` at least reported `total_matching` beside its
       * capped 100 rows. This one reported only `returned`, so a window holding
       * 400 contracts came back as 100 with nothing saying the other 300
       * existed — a truncation the answer could not mention because it was not
       * told about it. Both denominators are added here in one change.
       *
       * `maintenance_value` is the column this VIEW exposes; `contract_value`
       * is NOT on it (checked, rather than assumed — PostgREST fails the whole
       * query on an unknown column and the failure reads as "no rows"). The two
       * differ in coverage: 3,292 plans carry a non-null maintenance_value and
       * only 80 a non-zero one, against 261 for contract_value. That gap is
       * itself the point of reporting coverage rather than a bare sum.
       *
       * There is no currency column on this view. Laravel records Singapore
       * dollars, so `coveredTotal` falls back to SGD; if a second currency ever
       * appears in Laravel this is where it would have to be read.
       */
      const scan: Array<Record<string, unknown>> = [];
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        let scanQ = supabase
          .from("v_maintenance_expiry")
          .select("maintenance_value")
          .gte("days_until_end", lo)
          .lte("days_until_end", hi)
          .order("id", { ascending: true })
          .range(from, from + PAGE - 1);
        if (args.credit_type != null) {
          const ct = String(args.credit_type).toLowerCase();
          if (ct === "paid" || ct === "free") scanQ = scanQ.eq("credit_type", ct);
        }
        if (args.max_remaining_hours != null) {
          scanQ = scanQ.lte("bal_man_hours", Number(args.max_remaining_hours));
        }
        const { data: page, error: scanError } = await scanQ;
        if (scanError) return { error: scanError.message };
        scan.push(...(page ?? []));
        if (!page || page.length < PAGE) break;
      }

      const windowWords =
        daysAhead >= 0
          ? `maintenance contracts ending in the next ${daysAhead} days`
          : `maintenance contracts that ended in the last ${Math.abs(daysAhead)} days`;

      // Same leak, same fix — `maintenance_value` sits on every returned
      // contract row and this tool is behind the same `renewals` capability.
      // `bal_man_hours` and the rest of the service-credit columns are NOT
      // money and survive, which is the distinction Rupash drew on 2026-08-15.
      const canSeeMaintenanceMoney = !capabilities || capabilities.has("client.money");
      const maintenancePayload = {
        window_days: daysAhead,
        total_matching: scan.length,
        returned: data?.length ?? 0,
        recorded_value: coveredTotal(windowWords, scan, "maintenance_value"),
        contracts: data ?? [],
        note: "Laravel keeps every renewal year as its own row, so a client renewing for years appears several times with different periods. That is history, not duplication.",
      };
      const maintenanceSafe = redactMoney(maintenancePayload, canSeeMaintenanceMoney);
      return maintenanceSafe.note
        ? { ...maintenanceSafe.data, access_note: maintenanceSafe.note }
        : maintenanceSafe.data;
    }

    case "portfolio_summary": {
      const dimension = String(args.dimension ?? "").trim();
      const allowed = ["hosting_type", "project_type", "plan_type", "line_type", "renewal_status"];
      if (!allowed.includes(dimension)) {
        return { error: `dimension must be one of: ${allowed.join(", ")}` };
      }
      const { data, error } = await supabase.rpc("portfolio_summary", { dimension });
      if (error) return { error: error.message };
      return {
        dimension,
        buckets: data ?? [],
        note:
          dimension === "hosting_type" || dimension === "project_type"
            ? "Counts are per maintenance record, not per client — a client with several years of history is counted once per period. 'Unknown' means the source row had no value set."
            : undefined,
      };
    }

    /* The specialists. Each is one query and one purpose — see
     * tools-focused.ts. Money is redacted inside each function rather than
     * here, so a new specialist cannot ship without it. */
    case "get_maintenance": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getMaintenance(supabase, clientId, !capabilities || capabilities.has("client.money"));
    }

    case "get_service_credits": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getServiceCredits(supabase, clientId);
    }

    case "get_domains": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getDomains(supabase, clientId, !capabilities || capabilities.has("client.money"));
    }

    case "get_hosting": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getHosting(supabase, clientId, !capabilities || capabilities.has("client.money"));
    }

    case "get_ssl": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getSsl(supabase, clientId, !capabilities || capabilities.has("client.money"));
    }

    case "get_cdn": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getCdn(supabase, clientId, !capabilities || capabilities.has("client.money"));
    }

    case "get_contacts": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getContacts(supabase, clientId);
    }

    case "get_websites": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      return await getWebsites(supabase, clientId);
    }

    case "live_site_check": {
      const domain = String(args.domain ?? "").trim();
      if (!domain) return { error: "domain is required" };

      const live = await checkSite(domain);
      const recorded = args.recorded_expiry ? String(args.recorded_expiry) : null;
      const disagreement = compareWithRecord(live, recorded);

      return {
        ...live,
        checked_at: new Date().toISOString(),
        recorded_expiry: recorded,
        // Named so the model cannot miss it. This is the one field worth
        // volunteering unprompted — a record that disagrees with the
        // certificate is exactly what nobody thought to ask about.
        record_disagrees_with_reality: disagreement,
        note:
          "This is live, read directly from the server just now. Where it disagrees with our stored " +
          "records, the live certificate is authoritative and the record needs updating.",
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
