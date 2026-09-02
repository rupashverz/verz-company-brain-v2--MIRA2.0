/**
 * Rupash's ask, 2026-08-29: *"can you also quote the source of the information
 * (like this is from blah blah file, document etc.. maybe the line number of
 * the base records) for each answer so that we can know if the answer is
 * accurate or not."*
 *
 * The existing provenance line (note 14) names SYSTEMS — *"Freshdesk (synced 14
 * hours ago)"*. This names the actual RECORDS: which SOP, which maintenance
 * record, which Lark line, which ticket.
 *
 * ── DERIVED FROM THE RESULT, NEVER ASKED OF THE MODEL ───────────────────────
 *
 * The same rule `answer-provenance.ts` was built on, and it matters more here,
 * not less. A model asked to cite its sources will happily produce
 * *"maintenance record #4087"* for an answer it invented — and a fabricated
 * citation is worse than none, because it is more convincing. That file's
 * phrase for it: *"an inference wearing a citation."*
 *
 * Everything here is read out of the object the tool actually returned. It
 * cannot cite a record that was not in the result, because it has no way to
 * name one.
 *
 * ── EVERY FIELD BELOW WAS READ OFF A REAL PAYLOAD, NOT GUESSED ──────────────
 *
 * CLAUDE.md records the cost of guessing here: the first `summariseToolResult`
 * invented `r.tickets` and `summary.client_name`, neither of which exists, so
 * every trace reported "client: … 0 tickets" for clients with both.
 *
 * So the shapes were dumped from live `tool_calls.result_payload` and from the
 * tables themselves before this was written:
 *
 *   client_360   → client{name} · maintenance_plans[]{laravel_maintenance_id,
 *                  project_name, plan_type} · service_lines[]{lark_record_id,
 *                  description, line_type, domain_linked} ·
 *                  recent_tickets[]{freshdesk_ticket_id, subject} ·
 *                  websites[]{domain}
 *   knowledge_search → documents[]{id, title, source_url}
 *
 * ── "LINE NUMBER OF THE BASE RECORDS" — WHAT IS ACTUALLY AVAILABLE ──────────
 *
 * A Lark Base has no line numbers. Rows are addressed by an opaque record id
 * (`recXXXXXXXX`), which is stable across edits and reordering in a way a row
 * number would not be — someone inserting a row above would change every
 * number below it, and a citation written yesterday would then point at the
 * wrong line.
 *
 * So a Lark citation carries the record id AND a human label (the domain or
 * description), because `recuTxHnLm` alone is not something a person can check
 * and the label is what lets them find the row by eye. Laravel records use
 * their real `laravel_maintenance_id`, Freshdesk its ticket number — both of
 * which ARE the numbers staff already use.
 */

/** One thing an answer rested on, specific enough to go and look at. */
export interface Citation {
  /** Which system it lives in — groups the rendered line. */
  system: "laravel" | "lark" | "freshdesk" | "sop" | "website";
  /** What a person would recognise: a project name, a domain, an SOP title. */
  label: string;
  /** The identifier they would search by. Omitted when there is no stable one. */
  ref?: string;
  /**
   * DISTINCTIVE values from this record — the ones that would only appear in an
   * answer if the answer actually used it. Consumed by `citationsUsedIn`.
   *
   * Deliberately excludes the CLIENT NAME. Every record of a client carries it,
   * so matching on it would confirm every candidate and confirm nothing.
   */
  match?: string[];
  /**
   * WHAT KIND OF EVIDENCE THIS IS — roadmap 5.10.
   *
   * `quoted` (the default, and every record citation): a distinctive value
   * from this row appears verbatim in the answer, so the answer demonstrably
   * used it. That is the guarantee this module is built on and it is not
   * being loosened.
   *
   * `retrieved`: the model was HANDED this document as context for this turn
   * and there were few enough of them that "it informed the answer" is a fair
   * statement. It is a WEAKER claim, and it is rendered as a weaker claim
   * rather than smuggled in beside the strong ones.
   *
   * ── WHY THIS EXISTS AT ALL ──────────────────────────────────────────────
   *
   * Measured for 5.10: **the "Based on:" line had never once named a knowledge
   * document.** The match value was the document's whole title, and an answer
   * about the Compliance plan does not contain the string "WordPress Website
   * Maintenance Packages and Prices — Basic, Optimize, Compliance, Secure".
   * Every knowledge citation was dropped on every question, so a reader was
   * never told which SOP an answer rested on.
   *
   * The obvious fix — matching looser strings from the body — was rejected:
   * an SOP answer PARAPHRASES, so verbatim matching would still miss almost
   * everything, and every string short enough to hit would be short enough to
   * hit the wrong document. **So the claim changed instead of the evidence.**
   */
  evidence?: "quoted" | "retrieved";
  /**
   * For a knowledge document, the corpus it actually came from — its own
   * `knowledge_documents.source`.
   *
   * ── WHY `system` CANNOT ANSWER THIS (roadmap 5.9) ──────────────────────────
   *
   * `system` is the READER-facing grouping and every knowledge document shares
   * one: they are all "SOP" in the Based-on line. The provenance line needs a
   * different fact — which ORIGIN this particular document has — and the two
   * stopped being the same thing the moment the corpus stopped having one
   * origin. Today 4 of 19 documents are `manual` (the hand-seeded Cloudflare
   * note and the three maintenance brochures) and `ticket_synthesis` is a
   * registered writer with rows still to come.
   *
   * Collapsing them is exactly the bug 5.9 names: `sop` mapped to `lark_wiki`,
   * so a brochure answer was footed "Lark Wiki SOP library" — a system it did
   * not come from.
   *
   * Absent on every non-knowledge citation, where `system` genuinely does
   * determine the origin and there is nothing per-record to carry.
   */
  sourceKey?: string;
}

const clean = (v: unknown): string => String(v ?? "").trim();

/**
 * A date as an answer might write it, both ways.
 *
 * Records hold `2026-10-17`; MIRA writes "17 Oct 2026". Matching only the
 * stored form would miss every date the answer actually quotes, which is the
 * commonest thing an expiry answer contains.
 */
function dateForms(v: unknown): string[] {
  const iso = clean(v);
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return [];
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return [iso.slice(0, 10)];
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const day = d.getUTCDate();
  const mon = months[d.getUTCMonth()];
  const yr = d.getUTCFullYear();
  return [iso.slice(0, 10), `${day} ${mon} ${yr}`, `${mon} ${day}, ${yr}`];
}

/**
 * Above this many retrieved documents, a knowledge citation must earn its
 * place the same way a record does.
 *
 * Three, because `knowledge_search` returns the top matches and a question
 * answered from four or more SOPs at once is not one anybody can attribute to
 * a document anyway. Chosen as the point where "the model was given this"
 * stops being a fair claim, not tuned to make a number look good.
 */
const RETRIEVED_EVIDENCE_MAX = 3;

/** Values distinctive enough to prove a record was used. Never the client name. */
function distinctive(...vals: unknown[]): string[] {
  return vals.flatMap((v) => (Array.isArray(v) ? v : [clean(v)])).filter((v) => typeof v === "string" && v.length >= 4);
}

/** Bounded so one citation cannot dominate the line. */
const short = (v: unknown, max = 48): string => {
  const s = clean(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/**
 * Pull citations out of one tool result.
 *
 * Returns [] rather than throwing on an unexpected shape. A citation line is a
 * courtesy on top of a working answer; a malformed result must not cost the
 * answer itself, which is the same trade `buildProvenanceLine` makes.
 *
 * IF YOU ADD A TOOL, ADD A CASE — and write it from the tool's real return
 * shape, as the header says.
 */
export function extractCitations(toolName: string, result: unknown): Citation[] {
  if (result == null || typeof result !== "object") return [];
  const r = result as Record<string, unknown>;
  if (typeof r.error === "string") return [];

  const out: Citation[] = [];
  const arr = (k: string): Record<string, unknown>[] =>
    Array.isArray(r[k]) ? (r[k] as Record<string, unknown>[]) : [];

  switch (toolName) {
    // `find_client` delegates to the same builder as client_360, so it shares
    // this case rather than duplicating it — the same reason
    // `summariseToolResult` groups them.
    case "client_360":
    case "find_client": {
      for (const p of arr("maintenance_plans")) {
        const id = clean(p.laravel_maintenance_id);
        // A plan with no Laravel id cannot be looked up, so it is not cited.
        // Naming a record nobody can find is the failure this whole module is
        // supposed to prevent, in miniature.
        if (!id) continue;
        out.push({
          system: "laravel",
          label: short(p.project_name || p.plan_type || "maintenance record"),
          ref: `#${id}`,
          // NOT project_name: on these rows it is usually the client's own
          // name, which every plan shares, so it would confirm all of them.
          match: distinctive(id, p.plan_type, dateForms(p.end_date), dateForms(p.start_date)),
        });
      }
      for (const l of arr("service_lines")) {
        const id = clean(l.lark_record_id);
        if (!id) continue;
        out.push({
          system: "lark",
          label: short(l.domain_linked || l.description || l.line_type || "service line"),
          ref: id,
          match: distinctive(
            id,
            l.domain_linked,
            l.plan_name,
            l.provider,
            l.renew_note,
            dateForms(l.expires_at)
          ),
        });
      }
      for (const t of arr("recent_tickets")) {
        const id = clean(t.freshdesk_ticket_id);
        if (!id) continue;
        out.push({
          system: "freshdesk",
          label: short(t.subject || "ticket"),
          ref: `#${id}`,
          match: distinctive(id, t.subject),
        });
      }
      break;
    }

    // The specialists. Each returns rows from ONE source, so the citation is
    // whichever identifier that source uses — a Lark record id for a service
    // line, a Laravel id for a maintenance row. Written from the columns
    // `tools-focused.ts` actually selects, not from what they might hold.
    case "get_domains":
    case "get_hosting":
    case "get_ssl":
    case "get_cdn": {
      for (const row of arr("rows")) {
        // v_service_expiry exposes the service_lines PK as `id`; the Lark
        // record id is not selected there, so the row's own id is what a
        // person can actually look up.
        const id = clean(row.id);
        if (!id) continue;
        out.push({
          system: "lark",
          label: short(row.domain || row.description || row.line_type || "service line"),
          ref: id,
          match: distinctive(id, row.domain, row.provider, row.renew_note, dateForms(row.expires_at)),
        });
      }
      break;
    }

    case "get_maintenance":
    case "get_service_credits": {
      for (const row of arr("rows")) {
        const id = clean(row.id);
        if (!id) continue;
        out.push({
          system: "laravel",
          label: short(row.project_name || row.plan_type || "maintenance record"),
          ref: `#${id}`,
          match: distinctive(id, row.plan_type, dateForms(row.end_date), dateForms(row.start_date)),
        });
      }
      break;
    }

    // get_contacts and get_websites are deliberately NOT cited. A contact or a
    // site is not a RECORD an answer rests on the way a contract or a hosting
    // line is — citing "we hold this person's email" adds noise to a footer
    // whose job is to name the records a claim came from.
    case "get_contacts":
    case "get_websites":
      break;

    case "knowledge_search": {
      // HOW MANY CAME BACK IS THE WHOLE GATE. The "it was handed to the
      // model" argument holds for two or three documents and dissolves for
      // twenty: at that point the model is picking from a pile again, which
      // is the case the verbatim rule exists for. Above the threshold these
      // fall back to matching on the title and are dropped exactly as before
      // — a weaker line, honestly weaker.
      const docs = arr("documents");
      const handedFew = docs.length > 0 && docs.length <= RETRIEVED_EVIDENCE_MAX;
      for (const d of docs) {
        const title = clean(d.title);
        if (!title) continue;
        // The TITLE is the ref here, because that is what a person types into
        // the Lark Wiki search. A uuid would be technically precise and
        // practically useless.
        // A retrieved SOP is different in kind: the model was GIVEN it as
        // context for this turn, so its use is not in question the way a row
        // inside a 40-record payload is. Its title is the match value.
        //
        // `source` is the document's OWN origin and is read rather than
        // assumed — see `sourceKey` on the interface. `tools.ts` has selected
        // it since 0126 and has passed it through since the mapper stopped
        // dropping it; a result that predates that, or a row with a null
        // source, simply carries no key and the provenance line falls back to
        // the tool's declared binding rather than inventing an origin.
        const source = clean(d.source);
        out.push({
          system: "sop",
          label: short(title, 60),
          // Kept, and still the strong path: an answer that names the document
          // is quoted evidence and is rendered as such.
          match: distinctive(title),
          ...(handedFew ? { evidence: "retrieved" as const } : {}),
          ...(source ? { sourceKey: source } : {}),
        });
      }
      break;
    }

    case "expiring_services":
    case "expiring_maintenance": {
      // These return many rows by design — 99 in one real trace. Citing them
      // all would bury the answer, so the count is what gets stated and the
      // caller renders "and N more". Still cited individually first, so the
      // few that fit are checkable.
      for (const s of [...arr("services"), ...arr("expiring"), ...arr("rows")]) {
        const larkId = clean(s.lark_record_id);
        const laravelId = clean(s.laravel_maintenance_id);
        if (larkId) {
          out.push({
            system: "lark",
            label: short(s.domain_linked || s.description || "service"),
            ref: larkId,
            match: distinctive(larkId, s.domain_linked, s.plan_name, dateForms(s.expires_at)),
          });
        } else if (laravelId) {
          out.push({
            system: "laravel",
            label: short(s.project_name || "maintenance"),
            ref: `#${laravelId}`,
            match: distinctive(laravelId, dateForms(s.end_date)),
          });
        }
      }
      break;
    }

    case "search_clients": {
      // Deliberately NOT cited. A search result is a list of candidates the
      // model then looks INTO with client_360; citing it would credit the
      // answer to a lookup that only narrowed the field, and the real records
      // get cited by the call that actually read them.
      break;
    }

    default:
      break;
  }

  return out;
}

/**
 * Keep only the records the ANSWER actually used.
 *
 * ── WHY THIS EXISTS: CITING THE PAYLOAD IS CITING THE WRONG THING ───────────
 *
 * Reported twice by Rupash. Asking "when is the hosting of carecorner
 * expiring?" produced a correct one-line answer about a single Lark hosting
 * row — and cited **fourteen Laravel maintenance records** plus Freshdesk,
 * because `client_360` returns a client's ENTIRE history and the citation
 * layer credited the answer to all of it.
 *
 * The fast path could be fixed exactly (it selects one row, so it cites that
 * row). The reasoner cannot: the model receives the whole payload and chooses
 * from it, and nothing records which parts it used.
 *
 * ── SO THE TEST IS THE ANSWER TEXT ITSELF ───────────────────────────────────
 *
 * A record is cited only when a distinctive value FROM it appears in the
 * answer. For the CareCorner turn that is `Vodien`, `Migrating out` and the
 * expiry date — all three in the reply, all three from one row — while the
 * Laravel plans contributed nothing the answer says.
 *
 * It is evidence rather than proof: an answer could mention a date that two
 * records share. But it is a far tighter claim than "everything the tool
 * returned", and it errs toward citing FEWER records, which is the right
 * direction. A citation that is wrong gets checked and destroys trust in the
 * rest; a citation that is missing costs a convenience.
 *
 * When nothing matches, this returns [] and the answer carries no "Based on"
 * line at all. The Sources line still names the systems, which remains true.
 */
export function citationsUsedIn(answer: string, citations: readonly Citation[]): Citation[] {
  const text = String(answer ?? "").toLowerCase();
  if (!text) return [];
  return citations.filter((c) => {
    const values = c.match ?? [];
    // A citation with no distinctive values cannot prove itself, so it is
    // dropped rather than kept on the benefit of the doubt — UNLESS it carries
    // `retrieved`, which is a different and weaker claim that does not rest on
    // the answer text at all. See the field's own comment.
    if (values.some((v) => v.length >= 4 && text.includes(v.toLowerCase()))) return true;
    return c.evidence === "retrieved";
  });
}

/** Human names for the systems, matching the provenance line's wording. */
const SYSTEM_LABEL: Record<Citation["system"], string> = {
  laravel: "Laravel",
  lark: "Lark Base",
  freshdesk: "Freshdesk",
  sop: "SOP",
  website: "site record",
};

/**
 * Render citations as the "what this came from" line, or null when there is
 * nothing specific to name.
 *
 * CAPPED, and the cap is the point. An answer about a client with 40 service
 * lines would otherwise carry 40 citations and bury itself; a reader who wants
 * all of them is looking at the wrong surface and should open the client
 * record. Six, then a count.
 */
export function renderCitations(citations: readonly Citation[], max = 6): string | null {
  if (!citations.length) return null;

  // Deduplicated on system+ref, because the same plan can appear under both
  // `maintenance_plans` and a site's own `maintenance` array in one result.
  const seen = new Set<string>();
  const unique: Citation[] = [];
  for (const c of citations) {
    const key = `${c.system}|${c.ref ?? c.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }

  const shown = unique.slice(0, max);
  const parts = shown.map((c) => {
    const sys = SYSTEM_LABEL[c.system];
    // MARKED, because the two claims are different and a reader who cannot
    // tell them apart is being told the weaker one is the stronger one. Four
    // words rather than a symbol: a footnote glyph in a Lark message is a
    // thing nobody looks up.
    const how = c.evidence === "retrieved" ? " — retrieved for this question" : "";
    return (c.ref ? `${sys} ${c.ref} (${c.label})` : `${sys}: ${c.label}`) + how;
  });

  const extra = unique.length - shown.length;
  // Numbered for the same reason the provenance line is: six record ids on
  // one line are unscannable without them, and a number is what somebody says
  // out loud when they mean "that third one is wrong".
  const numbered = parts.map((t, k) => `${k + 1}. ${t}`);
  const tail = extra > 0 ? [`${numbered.length + 1}. and ${extra} more record${extra === 1 ? "" : "s"}`] : [];
  // ONE PER LINE, same reason as the provenance line: six record ids joined
  // by middots wrapped mid-item in Lark, splitting a number from its record.
  return [`Based on:`, ...numbered, ...tail].join("\n");
}
