#!/usr/bin/env node
/**
 * THE MERGE RULEBOOK — one authoritative place deciding when two client
 * records may be treated as the same company.
 *
 * Written 2026-08-15 after Rupash said, plainly: "I am very very worried
 * about your sync ... you can't merge anyhow just by name as people can
 * have same names. however, you can check if the name is same then go for
 * company name if different then means different person. but if same
 * company then check domain name etc etc."
 *
 * Every rule below exists because of a specific incident in this project,
 * named in its comment. Nothing here is theoretical.
 *
 * THE LADDER, in order. A merge must clear EVERY checkpoint. The first
 * failure stops it, and the reason is reported rather than swallowed.
 *
 *   CP0  HISTORY IS NEVER COLLAPSED
 *   CP1  A NAME ALONE IS NEVER SUFFICIENT
 *   CP2  DIFFERENT COMPANY NAMES => DIFFERENT CLIENTS
 *   CP3  A SHARED DOMAIN IS THE ONLY PRIMARY EVIDENCE
 *   CP4  NO TRANSITIVE CHAINING
 *   CP5  NEVER FUSE TWO RECORDS THAT BOTH HOLD DATA ON DIFFERENT DOMAINS
 *   CP6  ORG-vs-ORG NEEDS A SECOND SIGNAL
 *
 * Import `evaluateMerge` rather than re-deriving any of this inline; a
 * second copy of these rules is a second thing to keep correct.
 *
 * ===================================================================
 * SYNC RULES — the non-merge half, learned the same way
 * ===================================================================
 *
 * S1. NEVER ROUTE A CALENDAR DATE THROUGH A Date OBJECT.
 *     `new Date(mysqlDate).toISOString()` reinterprets a plain date as a
 *     local-midnight instant, so in UTC+8 every date lands a day earlier.
 *     This silently shifted 4,464 start dates and 4,450 end dates —
 *     including expiry dates. Use the driver's `dateStrings: true` and take
 *     the first ten characters, or read local Date components. Found only by
 *     comparing both databases directly; no unit test would have caught it,
 *     because the sync's own helper was the thing that was wrong.
 *
 * S2. CAPTURE UNMAPPED SOURCE FIELDS, DON'T DROP THEM.
 *     Build the "extras" blob by EXCLUSION (everything without its own
 *     column) rather than an allow-list, so a new field in the source lands
 *     automatically. 13 Lark fields were being dropped outright, including
 *     the whole renewal-reminder trail (R1/R2/R3 Done, 1st/2nd/3rd Remind,
 *     Final Reminder) and Owner — precisely the state a future expiry sweep
 *     must read before chasing a renewal someone already chased.
 *
 * S3. RECONCILE AGAINST THE SOURCE, NOT AGAINST YOUR OWN MAPPING.
 *     scripts/reconcile-laravel.mjs and reconcile-lark.mjs re-derive every
 *     expected value from the raw source row. A test that imports the sync's
 *     transformation can only ever confirm the sync agrees with itself.
 *     Run both after touching either sync.
 *
 * S4. CHECK COLUMN PRECISION BEFORE CALLING A DIFFERENCE A BUG.
 *     `price` is numeric(_,2), so Postgres rounds to cents on write. Two
 *     Lark rows hold 336.0012023 (a price with a date typed into it) and
 *     storing 336.00 is correct behaviour, not data loss.
 *
 * S5. A ONE-TO-MANY RELATIONSHIP NEVER GETS "FIRST ONE WINS".
 *     Storing "the first email seen per client" discarded nine of the ten
 *     people behind the name "Michelle". Any `if (!map.has(key))` over a
 *     one-to-many is a data-loss bug until proven otherwise.
 *
 *     **THIS RULE WAS WRITTEN DOWN AND THEN BROKEN TWICE IN THE SAME FILE.**
 *     `sync-lark.mjs` carried both shapes at once until 2026-08-16:
 *
 *         const emails = parseEmails(row["Email Address"]);  // parses ALL
 *         if (clientId && !clientContacts.has(clientId)) {   // first ROW wins
 *           clientContacts.set(clientId, { email: emails[0] })// first EMAIL wins
 *         }
 *
 *     818 service lines across 682 clients carry more than one POC email, and
 *     one person of each pair was invisible to search, to client_360 and to
 *     MIRA. Rupash found it by asking a question and checking the answer
 *     against Lark. **The rule is not enough on its own — grep for `[0]` and
 *     `!map.has(` on any collection whose source field can hold a list, and
 *     count the multi-valued rows before assuming there are none.**
 *
 *     Note the near-miss that made it recoverable: rule S2 had already stored
 *     the full list in `service_lines.poc_emails`, so nothing was lost from
 *     Lark and the fix was a re-run rather than a re-import.
 *
 * S6. A ONE-OFF DATA FIX THAT THE SYNC WILL UNDO IS NOT A FIX.
 *     `fix-service-line-owners.mjs` aligned 138 service lines with their
 *     websites' owners one morning; the next Lark sync put every one of them
 *     back the same evening, because the sync resolves a client per Lark
 *     FAMILY and the bundle split had made a family span several clients.
 *     Same shape as the merge that undid itself until `client_aliases` existed
 *     (see CP0's neighbours): if a repair addresses a state the sync
 *     recomputes, the rule belongs IN the sync, not in a script beside it.
 *     After repairing data, ask what will recreate it, and run the sync to
 *     find out rather than assuming.
 *
 * S7. AN UPSERT-ONLY SYNC CANNOT SEE A DELETION, AND SILENCE LOOKS LIKE
 *     AGREEMENT. `sync-lark.mjs` upserted every record it fetched and did
 *     nothing about the rest, so when 1,000 records were deleted in the Lark
 *     Base on 2026-08-17 those rows kept their expiry dates, their statuses
 *     and their renew notes indefinitely, and stayed in `v_service_expiry`
 *     — which is what MIRA answers renewal questions from and what the
 *     morning digest reads. All 15 integrity checks passed throughout. A row
 *     the source no longer has is not the same as a row the source did not
 *     mention, and only a sync that reconciles BOTH directions can tell them
 *     apart.
 *
 *     Two halves, and the second is the one that is easy to skip:
 *
 *     a) ABSENCE FROM A FETCH IS NOT EVIDENCE OF DELETION. A short page, a
 *        mid-fetch edit shifting offsets, a narrowed permission and a real
 *        deletion all look identical from the reading end. Confirm each
 *        candidate against the source individually before writing anything;
 *        a false tombstone hides a live renewal, which is the same bug
 *        pointed the other way. Here that is a `+record-get` per 100
 *        candidates, reading `record_not_found` off the manifest.
 *
 *     b) A RECORD THAT COMES BACK MUST BE UN-MARKED, on the same pass that
 *        refreshes everything else. A tombstone nothing can clear is a slow
 *        leak of live rows out of the read paths.
 *
 *     Mark, never delete — CP0 applies to the source's history too. And the
 *     filter belongs in the shared read path (`v_service_expiry`, migration
 *     0067), not in each caller, or the tool and the digest answer the same
 *     question differently.
 */

const LEGAL_SUFFIX_RE = /\b(pte\.?\s*ltd|private\s+limited|limited|ltd|llp|llc|inc|corp|corporation|company|group|holdings|enterprise|sdn\.?\s*bhd|pty)\b/i;
const ORG_WORD_RE = /\b(team|group|consultancy|consulting|services|solutions|technolog\w*|holdings|enterprise|corporation|company|associates|partners|international|agency|studio|systems|ltd|llp|llc|inc|pte)\b/i;

/**
 * Country and region words that turn one brand into two sister companies
 * (CP9). Deliberately a small ALLOWLIST of markets Verz actually operates
 * in, not a general gazetteer: a long list starts matching ordinary company
 * words ("Asia Pacific Glass") and blocking real merges. Tokens are >= 4
 * characters to match `tokens()`, so "uk" and "sg" are out by construction —
 * they are far too common inside real names to read as qualifiers.
 */
const COUNTRY_OR_REGION = new Set([
  "singapore", "malaysia", "indonesia", "philippines", "thailand", "vietnam",
  "china", "japan", "korea", "taiwan", "india", "australia", "zealand",
  "benelux", "swiss", "switzerland", "oceania", "pacific", "global",
]);

export function cleanName(raw) {
  return String(raw ?? "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
}

/** Company identity for comparison: legal suffixes and punctuation removed,
 * so "Winisc" and "Winisc Pte. Ltd." are recognised as one company rather
 * than blocking a clean merge as two. */
export function normalizeCompany(raw) {
  return cleanName(raw).toLowerCase().replace(new RegExp(LEGAL_SUFFIX_RE.source, "gi"), " ").replace(/[^a-z0-9]+/g, " ").trim();
}

export function looksLikeOrganisation(name) {
  return ORG_WORD_RE.test(cleanName(name));
}

/**
 * @param {object} a  { id, name, domains:string[], companies:string[], hasData:boolean, emailDomains:string[] }
 * @param {object} b  same shape
 * @param {object} ctx { sharedDomains:string[], componentSize:number }
 * @returns {{ merge:boolean, checkpoint:string, reason:string }}
 */
export function evaluateMerge(a, b, ctx = {}) {
  const sharedDomains = ctx.sharedDomains ?? [];
  const componentSize = ctx.componentSize ?? 2;

  // ---- CP1: A NAME ALONE IS NEVER SUFFICIENT ---------------------------
  // The fictional "Ace" client was built exactly this way: three unrelated
  // businesses (Evan Lim & Co, EL Development, Gen Art Asia) fused because
  // Laravel stored the contact nickname "Ace" for all of them. People share
  // names; companies do not share domains.
  if (sharedDomains.length === 0) {
    return {
      merge: false,
      checkpoint: "CP1",
      reason: "no shared domain — a matching name is never sufficient evidence on its own (people share names)",
    };
  }

  // ---- CP2: DIFFERENT COMPANY NAMES => DIFFERENT CLIENTS ---------------
  // Rupash's own rule. If both sides name a company and those companies
  // differ, they are different clients regardless of any other signal —
  // unless CP6 below finds a second, independent confirmation.
  const aCompanies = (a.companies ?? []).map(normalizeCompany).filter(Boolean);
  const bCompanies = (b.companies ?? []).map(normalizeCompany).filter(Boolean);
  const allCompanies = new Set([...aCompanies, ...bCompanies]);
  if (allCompanies.size > 1) {
    return {
      merge: false,
      checkpoint: "CP2",
      reason: `records name ${allCompanies.size} different companies (${[...allCompanies].slice(0, 4).join(" | ")}) — different companies are different clients even when they share a contact or a domain`,
    };
  }

  // ---- CP4: NO TRANSITIVE CHAINING -------------------------------------
  // Merging A-B, then B-C, then C-D silently collapses four companies into
  // one. Held back for real: "Irene Chiang / Singapore National Employers
  // Federation / Mr Heng / Singapore National Stroke Association / Yen Nee"
  // — five records spanning two genuinely different associations.
  if (componentSize > 2) {
    return {
      merge: false,
      checkpoint: "CP4",
      reason: `${componentSize} records are chained together; merging pairwise would fuse companies that are only indirectly linked`,
    };
  }

  // ---- CP5: NEVER FUSE TWO RECORDS THAT BOTH HOLD DATA ON DIFFERENT
  // DOMAINS. Each side's maintenance history belongs to a real company. If
  // both hold data and their domain sets are not essentially the same, a
  // merge would bundle two companies' histories into one record — the very
  // thing being unpicked elsewhere (425 records had absorbed 1,295
  // companies this way).
  if (a.hasData && b.hasData) {
    const aDomains = new Set(a.domains ?? []);
    const bDomains = new Set(b.domains ?? []);
    const overlap = [...aDomains].filter((d) => bDomains.has(d));
    const union = new Set([...aDomains, ...bDomains]);
    if (union.size > 0 && overlap.length === 0 && sharedDomains.length === 0) {
      return {
        merge: false,
        checkpoint: "CP5",
        reason: "both records hold real data on entirely different domains — merging would bundle two companies' histories together",
      };
    }
  }

  // ---- CP6: ORG-vs-ORG NEEDS A SECOND SIGNAL ---------------------------
  // A shared domain between a COMPANY and a PERSON'S name is unambiguous
  // (Laravel filed the contact instead of the firm). Between two different
  // ORGANISATIONS it is not: it can equally mean a vendor, parent or agency
  // relationship. Held back for real: "Dr. Mortgage" vs "OneStop
  // Professional Consultancy", "MultiNine Corporation" vs "Emporio Team".
  const aEmails = new Set(a.emailDomains ?? []);
  const bEmails = new Set(b.emailDomains ?? []);
  const sharedEmailDomains = [...aEmails].filter((d) => bEmails.has(d));
  const tokens = (s) => new Set(cleanName(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4));
  const aTok = tokens(a.name);
  const nameOverlap = [...tokens(b.name)].some((t) => aTok.has(t));

  // EITHER side reading as an organisation is enough to stop here, not both.
  // Requiring both was too lax and let through exactly the pair this rule
  // exists for: "Dr. Mortgage" (a brand name, no org-word in it) opposite
  // "OneStop Professional Consultancy". One of them being a distinct
  // business entity is what makes the relationship ambiguous; the other side
  // being a bare first name is what makes it obvious. So: ask a human unless
  // the discarded side is clearly a person.
  if (!sharedEmailDomains.length && !nameOverlap && (looksLikeOrganisation(a.name) || looksLikeOrganisation(b.name))) {
    return {
      merge: false,
      checkpoint: "CP6",
      reason: `"${cleanName(a.name)}" vs "${cleanName(b.name)}" — at least one side reads as a distinct organisation, with no shared contact email domain and no shared word, so the shared domain could be a vendor or parent relationship rather than one company`,
    };
  }

  // ---- CP7: A CORPORATE GROUP SHARES EMAIL DOMAINS ---------------------
  // CP6 accepts a shared contact email domain as its second signal, and for
  // a person-vs-company pair that is sound. Between two rows that BOTH carry
  // real operational history under names with nothing in common, it is not:
  // group companies share a mail system precisely because they are related
  // but separate. Caught here for real: "PSC Corporation" (4 plans, 101
  // tickets) and "Hanwell" (3 plans, 2 service lines) on topseller.com.sg —
  // Hanwell Holdings is PSC's parent, so the shared domain and the shared
  // mail domain are both explained without the two being one client.
  //
  // "Company-bearing" is plans and service lines, not tickets. A ticket
  // attaches to whoever raised it and never names the firm, so counting it
  // would block the person-into-company merges this script exists for
  // ("Jayden" carries two tickets and nothing else).
  const aBears = (a.plans ?? 0) + (a.lines ?? 0) > 0;
  const bBears = (b.plans ?? 0) + (b.lines ?? 0) > 0;
  if (aBears && bBears && !nameOverlap) {
    return {
      merge: false,
      checkpoint: "CP7",
      reason: `"${cleanName(a.name)}" and "${cleanName(b.name)}" both carry maintenance or renewal records under names sharing no word — a shared domain or mail domain between two firms with their own histories is a group or vendor relationship until a human says otherwise`,
    };
  }

  // ---- CP8: AN EMPTY ROW CANNOT CORROBORATE ----------------------------
  // CP2 compares company names taken from RECORDS, so a client holding no
  // plans, no service lines and no tickets contributes nothing to the set
  // and the check passes VACUOUSLY — absence of evidence reading as
  // agreement. That is how "Tai Sin (Maintenance 2019)" (0/0/0) came within
  // one run of swallowing "The Maia Concept", and "V2U Healthcare Pte Ltd"
  // (0/0/0) of being swallowed by "Physio World".
  //
  // Same failure as unrated feedback folded into neutral, and as a tool that
  // errors looking identical to one that returns nothing. An empty row is a
  // question, not a confirmation — and merging it away deletes a distinct
  // company name from the system for good.
  if ((!a.hasData || !b.hasData) && !nameOverlap) {
    const empty = !a.hasData ? a : b;
    return {
      merge: false,
      checkpoint: "CP8",
      reason: `"${cleanName(empty.name)}" holds no plans, service lines or tickets and shares no word with "${cleanName((empty === a ? b : a).name)}" — an empty row cannot corroborate its own merge, and CP2 passes it only because it has no records to disagree with`,
    };
  }

  // ---- CP9: SISTER COMPANIES SHARE A BRAND, NOT AN IDENTITY ------------
  // Rupash's own ruling on the subdomain families: "you can mark them
  // seperate for now.. NUS are also sepeartes but they are sister
  // companies". A shared brand word is exactly what makes CP6's nameOverlap
  // fire, so the sister-company case sails through the check meant to catch
  // it. "Terumo Indonesia (2024 MT)" and "Terumo 4 websites (2024 MT)" share
  // terumo.co.ph and the word "terumo", and are different national entities.
  const qualifier = (side, other) =>
    [...tokens(side.name)].find((t) => COUNTRY_OR_REGION.has(t) && !tokens(other.name).has(t));
  const aQual = qualifier(a, b);
  const bQual = qualifier(b, a);
  if (nameOverlap && (aQual || bQual)) {
    return {
      merge: false,
      checkpoint: "CP9",
      reason: `"${cleanName(a.name)}" and "${cleanName(b.name)}" share a brand word but differ by "${aQual ?? bQual}" — sister companies under one brand stay separate clients (Rupash's ruling on the NUS, Kumon and Solis families)`,
    };
  }

  return {
    merge: true,
    checkpoint: "passed",
    reason: `shared domain ${sharedDomains.join(", ")}${sharedEmailDomains.length ? `, corroborated by shared contact email domain ${sharedEmailDomains.join(", ")}` : ""}`,
  };
}

/**
 * CP0: HISTORY IS NEVER COLLAPSED.
 *
 * Rupash: "maintenance portal also has old records ... this year will also
 * have same records but the status will be active .. so this also needs to
 * be considered and should not merge else will lose the history of how many
 * years they are renewing with us."
 *
 * Verified on live data: 4,537 Laravel maintenance rows map to 4,537
 * maintenance_plans, one-for-one. Beauty Language shows five consecutive
 * years, 2021→2027, including the upgrade from Free to Platinum to Service
 * Credits. That history is the record of how long a client has renewed and
 * must never be deduplicated away.
 *
 * The structural guarantee: maintenance_plans is upserted on
 * laravel_maintenance_id, Laravel's own per-row primary key. Two rows for
 * the same company in different years have different ids, so they are two
 * rows here too. NOTHING in this codebase may deduplicate maintenance_plans
 * by company, domain or date — merging CLIENTS re-points plans, it never
 * combines or deletes them.
 *
 * This function is the assertion of that invariant; sync-verify calls it.
 */
export function checkHistoryPreserved({ totalPlans, distinctLaravelIds, nonLaravelPlans }) {
  const expected = distinctLaravelIds + nonLaravelPlans;
  return {
    ok: totalPlans === expected,
    detail: `${totalPlans} maintenance_plans for ${distinctLaravelIds} Laravel rows + ${nonLaravelPlans} local rows`,
  };
}
