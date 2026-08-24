/**
 * 16.C.3 — cross-source verification: does Laravel and Lark's OWN reporting
 * of the same client ever contradict?
 *
 * THE ITEM'S NAMED EXAMPLE DID NOT SURVIVE CONTACT WITH THE DATA. It reads
 * "a service-credit count" — but service credits (man-hours) are a Laravel-only
 * concept: `maintenance_types.is_paid_service_credit`, `maintenance_plans.
 * man_hours`/`used_man_hours`/`bal_man_hours` (see hours-tracking.ts). Lark's
 * schema (`service_lines`) has no credit, hours or man-hour field anywhere —
 * confirmed by grepping sync-lark.mjs and by `scripts/cross-source-verify.mjs`'s
 * own live premise check, which greps every service_lines row for the words and
 * finds none. There is nothing for Laravel's hours figure to disagree WITH.
 *
 * THE REAL OVERLAP: whether the client relationship is still live. Laravel
 * states this via a maintenance contract's own dates (the same `has_live_plan`
 * signal v_client_rollup already computes). Lark states it independently, in
 * plain text staff already type into `service_lines.renew_note` — and
 * migration 0112 already turned 18 raw spellings into 8 outcomes, two of which
 * (`left`, `ceased`) are themselves an assertion that the client is GONE:
 * moved to another provider, or stopped trading. Reusing that vocabulary
 * (renewal-vocabulary.ts) rather than re-deriving it is the same discipline
 * `hoursTracking`/`readFixtureDates` already established — one meaning per
 * word, not a second copy that can drift from the first.
 *
 * A contract can legitimately be Laravel-quiet while Lark is live (a client who
 * only ever bought hosting) or the reverse (maintenance only, no domain/hosting
 * through Verz) — v_client_rollup's own lifecycle ladder treats both as normal
 * and neither is a disagreement. The only combination that IS one: Laravel
 * asserting a live contract while Lark asserts, in the renewals desk's own
 * words, that the client already left or closed down. Both are POSITIVE claims
 * about the same fact ("is Verz still serving this client"), so unlike the
 * lifecycle ladder there is no priority order that resolves it — which is
 * exactly why this is a detector and not a reconciler.
 *
 * Plain types, relative imports with the extension, no path alias: loaded
 * directly by raw Node from both the live measurement script and its eval, the
 * same arrangement as hours-tracking.ts and renewal-vocabulary.ts.
 */
import { normaliseNote, NOTE_RULES } from "./renewal-vocabulary.ts";

export interface LaravelPlanFact {
  end_date: string | null;
  project_name?: string | null;
  status_raw?: number | string | null;
}

export interface LarkLineFact {
  id: string;
  line_type?: string | null;
  renew_note: string | null | undefined;
  expires_at?: string | null;
  source_deleted_at?: string | null;
}

export interface CrossSourceFinding {
  hasConflict: boolean;
  /** Laravel plans currently live (end_date >= today), only present on a conflict. */
  laravelLivePlans: LaravelPlanFact[];
  /** Lark lines whose renew_note asserts the client left or ceased trading. */
  larkDepartureLines: LarkLineFact[];
  /** True only when EVERY still-existing Lark line for the client says departed —
   *  the loose form (>=1 line) also fires when a client moved ONE domain to
   *  another host while keeping the maintenance retainer, which is not a real
   *  contradiction, just two vendors. */
  allLiveLinesDepart: boolean;
  message: string | null;
}

const DEPARTURE_OUTCOMES = new Set(["left", "ceased"]);

/** Is this renew_note one of the two outcomes that assert the client is gone,
 *  per the canonical vocabulary migration 0112 already built? Unknown or blank
 *  notes are not evidence of anything and must not be read as departure. */
export function isDepartureNote(renewNote: string | null | undefined): boolean {
  const key = normaliseNote(renewNote);
  if (!key) return false;
  const rule = NOTE_RULES[key];
  return !!rule?.outcome && DEPARTURE_OUTCOMES.has(rule.outcome);
}

/**
 * One client's worth of Laravel plans and Lark lines in, one verdict out.
 * `todayIso` is injectable so an eval can assert a fixed instant rather than
 * "whatever day the suite happens to run" — the same reason hoursTracking()
 * takes it.
 */
export function findCrossSourceConflict(
  plans: LaravelPlanFact[],
  lines: LarkLineFact[],
  todayIso?: string
): CrossSourceFinding {
  const today = todayIso ?? new Date().toISOString().slice(0, 10);

  const laravelLivePlans = plans.filter((p) => !!p.end_date && p.end_date >= today);
  const larkDepartureLines = lines.filter((l) => isDepartureNote(l.renew_note));

  if (laravelLivePlans.length === 0 || larkDepartureLines.length === 0) {
    return { hasConflict: false, laravelLivePlans: [], larkDepartureLines: [], allLiveLinesDepart: false, message: null };
  }

  const liveLines = lines.filter((l) => !l.source_deleted_at);
  const departingLiveLines = larkDepartureLines.filter((l) => !l.source_deleted_at);
  const allLiveLinesDepart = liveLines.length > 0 && departingLiveLines.length >= liveLines.length;

  return {
    hasConflict: true,
    laravelLivePlans,
    larkDepartureLines,
    allLiveLinesDepart,
    message:
      `Laravel shows a live maintenance contract (through ${laravelLivePlans
        .map((p) => p.end_date)
        .sort()
        .reverse()[0]}), but Lark's renewals desk recorded this client as ` +
      `${departingLiveLines.length ? "" : "(on a line since removed from the Base) "}` +
      `"${larkDepartureLines[0].renew_note}" — the two sources disagree about whether this client is still active. ` +
      "Say both, rather than choosing one.",
  };
}
