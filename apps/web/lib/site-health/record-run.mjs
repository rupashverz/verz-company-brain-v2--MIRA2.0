/**
 * Turn a check result into the two rows it belongs in.
 *
 * ONE IMPLEMENTATION, TWO CALLERS — the nightly watchlist run and the
 * console's "check now" box. They already share `fullCheck`, and this is the
 * other half of that decision: if each wrote its own history row, the two
 * would drift in exactly the way "one implementation of is this site healthy"
 * exists to prevent, and the drift would only be visible months later in a
 * history nobody could trust.
 *
 * TWO DESTINATIONS, DIFFERENT JOBS:
 *
 *   site_checks      the LATEST result, one row per site. Everything reads
 *                    this — the findings list, the counts, the digest.
 *   site_check_runs  APPEND-ONLY history, one row per check. Answers "since
 *                    when" and "how often", which a single row cannot.
 *
 * The history insert is deliberately allowed to fail without failing the
 * check: a lost history row is a gap in a chart, while a lost site_checks row
 * is a site that silently drops off the findings list. They are not the same
 * severity and must not share a fate.
 */

/** The columns both tables share, built once from a fullCheck() result. */
function measurements(result) {
  return {
    reachable: result.reachable,
    http_status: result.http_status,
    ns_ok: result.ns_ok,
    a_ok: result.a_ok,
    mx_ok: result.mx_ok,
    cert_days_remaining: result.cert_days_remaining,
    cert_valid_to: result.cert_valid_to,
    forms_ok: result.forms_ok,
    form_results: result.form_results,
    check_error: result.check_error,
    finding: result.finding,
  };
}

/**
 * Append one history row. Never throws — see the header for why a lost
 * history row must not fail the check that produced it.
 *
 * @param {object} supabase
 * @param {object} result a fullCheck() result
 * @param {string} scope 'watchlist' | 'manual'
 */
export async function recordRunHistory(supabase, result, scope) {
  try {
    const { error } = await supabase.from("site_check_runs").insert({
      domain: result.domain,
      checked_at: result.checked_at,
      checked_scope: scope,
      ...measurements(result),
    });
    if (error) {
      // Reported, not swallowed: a history that quietly stops filling looks
      // exactly like a site that stopped being checked.
      console.error(`[site-health] history row not written for ${result.domain}: ${error.message}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[site-health] history row not written for ${result.domain}: ${err?.message ?? err}`);
    return false;
  }
}

/** The latest-result row, shaped for site_checks. */
export function latestRow(result, scope, extra = {}) {
  return {
    domain: result.domain,
    last_checked_at: result.checked_at,
    checked_scope: scope,
    ...measurements(result),
    ...extra,
  };
}
