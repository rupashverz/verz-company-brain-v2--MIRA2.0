/**
 * Field-level redaction for the Money capability.
 *
 * WHY THIS EXISTS — AND WHY IT SHOULD HAVE EXISTED SOONER
 *
 * `client.money` has been in the capability matrix since migration 0029,
 * togglable on every role, described as "Contract values, prices, service
 * credits and man-hours" — and it gated nothing at all. No tool mapped to it,
 * and `client_360` spreads whole database rows into its response, so contract
 * values and prices reached every asker regardless of role.
 *
 * That was verified rather than reasoned about: asked as a Staff-role user,
 * MIRA returned Beauty Language's service-credit hours, usage, remaining
 * balance and contract value. Staff does not hold `client.money`.
 *
 * A capability that appears in an admin screen and enforces nothing is worse
 * than an absent one. It reads as a decision somebody made.
 *
 * TOOL FILTERING WAS NOT ENOUGH, and that is the design point. The existing
 * model gates whole TOOLS by capability, which works when a capability maps
 * onto a tool — renewals to `expiring_services`, knowledge to
 * `knowledge_search`. Money is not like that: it is a handful of FIELDS inside
 * the client_360 result, alongside contacts, websites and ticket history that
 * everyone should see. Removing the tool would take the whole client record
 * away to hide three numbers.
 *
 * So money is redacted at field level, and the response says plainly that it
 * was — a missing key would let the reasoner conclude "no contract value on
 * file", which is a different and misleading claim from "you may not see it".
 */

/** Columns that carry a commercial figure. */
const MONEY_FIELDS = [
  "contract_value",
  "maintenance_value",
  "renewal_rate_amount",
  "price",
] as const;

/**
 * SERVICE CREDITS ARE DELIBERATELY NOT REDACTED.
 *
 * Rupash, 2026-08-15: "service credits balances can be visible to staffs as
 * those are not sensitive data."
 *
 * He is right, and the distinction is real. `hours_remaining` is operational —
 * how much work a client can still draw — and the person answering the ticket
 * needs it. `contract_value` is commercial. The original capability
 * description bundled them, which is why they need separating rather than the
 * whole lot being hidden together.
 */
const NEVER_REDACTED = ["man_hours", "used_man_hours", "bal_man_hours", "credit_type"];

function stripRow<T extends Record<string, unknown>>(row: T): T {
  const out = { ...row };
  for (const f of MONEY_FIELDS) {
    if (f in out && !NEVER_REDACTED.includes(f)) delete (out as Record<string, unknown>)[f];
  }
  return out;
}

export interface RedactionResult<T> {
  data: T;
  /** Non-null when something was removed, so the caller can say so. */
  note: string | null;
}

/**
 * Remove commercial figures from a client-360 response when the asker lacks
 * the Money capability.
 *
 * `canSeeMoney` true returns the object untouched — including for service
 * callers and anyone in allow_all mode, so nothing changes for n8n, Dify or
 * the eval suite.
 */
export function redactMoney<T extends Record<string, unknown>>(
  client360: T,
  canSeeMoney: boolean
): RedactionResult<T> {
  if (canSeeMoney) return { data: client360, note: null };

  const out: Record<string, unknown> = { ...client360 };

  if (Array.isArray(out.maintenance_plans)) {
    out.maintenance_plans = (out.maintenance_plans as Record<string, unknown>[]).map(stripRow);
  }
  if (Array.isArray(out.service_lines)) {
    out.service_lines = (out.service_lines as Record<string, unknown>[]).map(stripRow);
  }
  // Lines deleted in Lark (0067) are still service_lines rows and still carry
  // a price. A historical charge is exactly as commercially sensitive as a
  // current one.
  if (Array.isArray(out.service_lines_removed_from_lark)) {
    out.service_lines_removed_from_lark = (
      out.service_lines_removed_from_lark as Record<string, unknown>[]
    ).map(stripRow);
  }

  return {
    data: out as T,
    // Written for the model to repeat, not for a log. Somebody who cannot see
    // a contract value should be told that plainly and pointed somewhere,
    // rather than left believing none is recorded.
    note:
      "Contract values, plan prices and renewal amounts have been removed from this result because " +
      "the person asking does not hold the Money capability. Do not guess at them or infer them from " +
      "other figures. If asked, say plainly that you cannot show commercial values at their access " +
      "level and that Rupash can grant it. Service-credit hours are NOT restricted — report those normally.",
  };
}
