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
export const MONEY_FIELDS = [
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Strip every money field from anywhere in the structure.
 *
 * IT USED TO NAME THE KEYS IT CLEANED, AND THAT IS THE BUG THIS EXISTS TO
 * CLOSE. The first version rewrote `out.maintenance_plans` and
 * `out.service_lines` and stopped there, which read as complete because those
 * are the two tables that hold prices. But `client_360` also returns `domains`,
 * `hosting`, `ssl` and `cdn` — `byType()` filters of the SAME service-line row
 * objects — and `stripRow` returned a shallow COPY, so rewriting
 * `service_lines` left the originals sitting in those four arrays with `price`
 * intact. Someone without the Money capability got line prices back through
 * `hosting`, underneath a note telling them commercial values had been removed.
 *
 * A key list has to be kept in step with a response shape that grows; a walk
 * does not. Anything added to client_360 later — another `byType` bucket, a
 * nested summary, a joined row — is covered because it exists, not because
 * somebody remembered to add it here.
 *
 * That is not hypothetical: `service_lines_removed_from_lark` (migration 0067)
 * arrived while this was being written and needed a branch of its own under the
 * old shape. A line deleted in Lark is still a service_lines row and still
 * carries a price — a historical charge is exactly as commercially sensitive as
 * a current one — and the walk covers it without being told.
 *
 * Returns copies; the input is never mutated, since callers (the admin console,
 * the reasoner) may hold the unredacted object for their own use.
 *
 * `seen` MAPS EACH ORIGINAL TO ITS CLEANED COPY rather than merely recording
 * that it has been visited. A visited-set is the reflex, and it recreates this
 * exact bug: the second sighting of a shared row returns the ORIGINAL, price
 * intact — which is what `service_lines` and `hosting` are, the same object
 * twice. Written that way first, and the eval caught it. The map also closes
 * the cycle case, since the copy is registered before its own fields are
 * walked.
 */
function stripDeep<T>(value: T, seen: Map<object, unknown> = new Map()): T {
  if (Array.isArray(value)) {
    const hit = seen.get(value);
    if (hit) return hit as T;
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(stripDeep(v, seen));
    return out as unknown as T;
  }
  if (isPlainObject(value)) {
    const hit = seen.get(value);
    if (hit) return hit as T;
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value)) {
      if ((MONEY_FIELDS as readonly string[]).includes(k) && !NEVER_REDACTED.includes(k)) continue;
      out[k] = stripDeep(v, seen);
    }
    return out as unknown as T;
  }
  // Strings, numbers, nulls, dates — and anything else with a prototype of its
  // own, which is left by reference rather than being flattened into a plain
  // object it is not.
  return value;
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

  return {
    data: stripDeep(client360),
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
