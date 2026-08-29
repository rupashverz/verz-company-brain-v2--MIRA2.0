/**
 * R24 — the JS twin of `is_subject_suppressed()` (migration 0169).
 *
 * WHY A TWIN AT ALL, given the migration says the SQL function is "the one
 * place that decides". Both contact-writing syncs consider thousands of people
 * per run — 5,132 contacts today — and one RPC per candidate is thousands of
 * round trips against a table that will hold a handful of rows. So the list is
 * fetched ONCE and matched locally.
 *
 * THE DUPLICATION IS REAL AND IS THE POINT OF `evals/suppression.mjs`. This
 * repo already has this exact shape: `canonical-domain.mjs` is the JS twin of
 * the SQL `canonical_domain()`, and `check-domain-parity.mjs` proves the two
 * agree on every real row. It exists because they DID disagree once —
 * `new URL()` strips embedded newlines where SQL cuts at the first one — and a
 * supposedly no-op re-run created 6 clients and 16 websites.
 *
 * Here the cost of drift is worse than duplicate rows: a person who asked to
 * be erased gets silently re-created by whichever side is wrong. So the parity
 * eval is not optional decoration, and it is in `gate`.
 *
 * NORMALISATION MUST MATCH THE SQL EXACTLY:
 *   email  lower(trim(x))
 *   name   lower(trim(x))
 *   phone  digits only — regexp_replace(x, '\D', '', 'g')
 */

/** Fetch the active suppression list once. Small by nature: this is a legal request, not a feature. */
export async function loadSuppressions(sb) {
  const { data, error } = await sb
    .from("data_subject_suppressions")
    .select("email, full_name, phone")
    .eq("active", true);
  // Destructure and CHECK. PostgREST answers a bad column list with an error
  // and a null `data`, which reads as "no rows" — and "no suppressions" is the
  // failure direction that silently re-creates someone who asked to be erased.
  if (error) throw new Error(`loadSuppressions: ${error.message}`);
  return data ?? [];
}

const normText = (v) => (typeof v === "string" ? v.trim().toLowerCase() : null);
const normPhone = (v) => (typeof v === "string" ? v.replace(/\D/g, "") : null);

/**
 * True when this person has asked not to be held.
 *
 * NAME ALONE NEVER MATCHES, and that is a correctness rule rather than
 * caution: 294 client names in this data cover more than one email address,
 * and rows named "Michelle" carry ten different addresses across nine
 * companies. Matching on a name would suppress strangers — which is itself a
 * data-protection failure, in the opposite direction.
 */
export function isSuppressed(list, { email = null, full_name = null, phone = null } = {}) {
  const e = normText(email);
  const n = normText(full_name);
  const p = normPhone(phone);
  for (const s of list) {
    const se = normText(s.email);
    const sn = normText(s.full_name);
    const sp = normPhone(s.phone);
    if (e && se && e === se) return true;
    // Phones match on SIGNIFICANT DIGITS — one a suffix of the other, minimum
    // 8 — because Lark stores country codes and Laravel does not, so
    // "+65 9123 4567" and "91234567" are the same person (0170). Exact
    // comparison missed exactly the case this key exists for, and both the SQL
    // and this twin agreed on that wrong answer: parity proves the two match
    // each other, never that either is right.
    if (n && p && sn && sp && n === sn && p.length >= 8 && sp.length >= 8) {
      if (p.endsWith(sp) || sp.endsWith(p)) return true;
    }
  }
  return false;
}
