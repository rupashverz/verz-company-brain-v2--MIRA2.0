/**
 * Variable substitution for outbound messages, in ONE implementation.
 *
 * Plain .mjs rather than TypeScript because both callers need it and they run
 * in different worlds: `lib/templates.ts` is imported by the Next.js server,
 * and `scripts/send-digest.mjs` is run by raw Node inside a GitHub Action. A
 * second copy for the script is exactly the shape this repo has been bitten by
 * — `canonical-domain.mjs` exists because a JS twin of a SQL function drifted,
 * and that one needed a parity test to keep it honest. One implementation needs
 * no parity test.
 *
 * DELIBERATELY DUMB: `{{name}}` is replaced by the value under `name` and
 * nothing else happens. No expressions, no conditionals, no loops. A template
 * language is a language, and one stored in a database and rendered on a server
 * is a way to run something nobody reviewed.
 *
 * A MISSING VARIABLE IS LEFT VISIBLE rather than blanked: `{{cost}}` arriving
 * in a Lark message is ugly and obvious, where an empty space reads as
 * "nothing was spent".
 */
export function fillTemplate(body, values) {
  const missing = [];
  const filled = String(body ?? "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (whole, name) => {
    const key = String(name).toLowerCase();
    if (!(key in values)) {
      missing.push(key);
      return whole;
    }
    return String(values[key]);
  });
  return { filled, missing: [...new Set(missing)] };
}
