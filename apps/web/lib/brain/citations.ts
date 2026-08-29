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
}

const clean = (v: unknown): string => String(v ?? "").trim();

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
        });
      }
      for (const l of arr("service_lines")) {
        const id = clean(l.lark_record_id);
        if (!id) continue;
        out.push({
          system: "lark",
          label: short(l.domain_linked || l.description || l.line_type || "service line"),
          ref: id,
        });
      }
      for (const t of arr("recent_tickets")) {
        const id = clean(t.freshdesk_ticket_id);
        if (!id) continue;
        out.push({ system: "freshdesk", label: short(t.subject || "ticket"), ref: `#${id}` });
      }
      break;
    }

    case "knowledge_search": {
      for (const d of arr("documents")) {
        const title = clean(d.title);
        if (!title) continue;
        // The TITLE is the ref here, because that is what a person types into
        // the Lark Wiki search. A uuid would be technically precise and
        // practically useless.
        out.push({ system: "sop", label: short(title, 60) });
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
          out.push({ system: "lark", label: short(s.domain_linked || s.description || "service"), ref: larkId });
        } else if (laravelId) {
          out.push({ system: "laravel", label: short(s.project_name || "maintenance"), ref: `#${laravelId}` });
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
    return c.ref ? `${sys} ${c.ref} (${c.label})` : `${sys}: ${c.label}`;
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
