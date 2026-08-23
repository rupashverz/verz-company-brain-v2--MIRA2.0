import { createHash } from "node:crypto";

/**
 * THE ANSWER CACHE KEY — ROADMAP 16.A.5.
 *
 * *"Answer cache keyed on normalised question PLUS the asker's capability set,
 * so a redacted answer can never be served to someone with different rights."*
 *
 * ── WHY THE CAPABILITY SET IS IN THE KEY, MEASURED RATHER THAN ASSERTED ─────
 *
 * Redaction in this system happens on the TOOL RESULT, before the model sees
 * it (`lib/brain/redact.ts`, guarantee 2 in `reasoner-interface.ts`). So the
 * ANSWER TEXT is already post-redaction prose. There is no second redaction
 * pass available on a cache hit and there must not be one: re-redacting English
 * means pattern-matching numbers out of a sentence, which is the guessing game
 * the field-level design exists to avoid.
 *
 * That leaves exactly one safe rule: **an entry may only ever be served back to
 * the same rights it was computed under.** The key is what enforces it.
 *
 * The split is not theoretical. Measured on the live directory
 * (`node scripts/cache-measure.mjs`): **112 of 126 active people are on the
 * `staff` role, which holds `renewals` and NOT `client.money`.** On 2026-08-24
 * `expiring_services` and `expiring_maintenance` were found returning `price`,
 * `currency` and `maintenance_value` to every one of them (16.A.9) — a live
 * leak, found by running the tool as a non-Money asker rather than by reasoning
 * about the gate. A cache keyed on the question alone recreates that leak with
 * a wider blast radius and **no tool call to find it in**: one Money-capable
 * person asks about renewals once, and the priced prose is then served from a
 * table to the other 112, instantly, for as long as the entry lives.
 *
 * ── WHAT GOES IN THE KEY, AND WHY EACH FIELD EARNS ITS PLACE ────────────────
 *
 *   v          Key schema version. The one lever for "what a capability MEANS
 *              changed" — e.g. MONEY_FIELDS gains a column, so `client.money`
 *              now hides more than it did when these entries were written.
 *              That is a code change and no data-derived field can see it.
 *              Bumping this orphans every old entry without a DELETE.
 *
 *   q          The normalised question. See normaliseQuestion below.
 *
 *   caps       The asker's RESOLVED capability list, canonicalised. The list,
 *              never the role name: if `role_capabilities` is edited at
 *              /admin/roles, every holder's resolved list changes and their key
 *              changes with it. Keying on `role_key` would have kept serving
 *              them yesterday's rights under today's role.
 *
 *   agent      Which agent answered. Different agent, different prompt and
 *              different tool set (15.3.2).
 *
 *   channel    Which door. `channels.config.formatting_rules` is per-channel
 *              (0101/0102) and the answer's SHAPE follows it — tables and
 *              headings on web, neither on Lark. 0101 seeded identical text on
 *              all three, so this splits nothing today; it is here because
 *              15.2.3 was the bug where one prompt silently constrained the
 *              wrong channel, and two channels sharing an answer is that bug's
 *              exact shape.
 *
 *   client     The `clientId` context hint. It is passed to the reasoner and
 *              changes what the answer is about.
 *
 *   prompt     A digest of the FULL assembled system prompt — base or pinned
 *              version, PLUS the escalation block (0054) and the channel
 *              formatting block. Deliberately wider than `promptDigest`'s own
 *              documented scope, which excludes the appended blocks on purpose
 *              because a VERDICT must have one digest per version. A cache has
 *              the opposite requirement: it must key on the bytes that were
 *              actually sent. So when Jen changes role and the escalation block
 *              moves, every entry orphans itself.
 *
 * ── WHAT IS DELIBERATELY NOT IN THE KEY ─────────────────────────────────────
 *
 *   tier       Because the only caller who can force a tier is a service
 *              caller (`body.tier`, service-caller-only), and service callers
 *              do not use this cache in either direction — see
 *              `answer-cache.ts`. Folding tier in would split the table for a
 *              population that never reads it.
 *
 *   is_super_admin / employee id
 *              Two people with identical rights must share an entry, or the
 *              cache stops being a cache. Identity is not a right.
 *
 * ── ONE NORMALISER, AND THE HONEST ACCOUNT OF WHY THERE ARE TWO COPIES ──────
 *
 * `normaliseQuestion()` already exists, in `scripts/corpus-measure.mjs`, and
 * folds 160 distinct spellings into 155. Two normalisers for one concept is a
 * failure this repo keeps re-learning, so this is not a decision taken lightly:
 *
 *   - Every `.mjs` in this lane imports the ORIGINAL and does not copy it.
 *     `scripts/cache-measure.mjs` takes `normaliseQuestion` straight from
 *     `corpus-measure.mjs`.
 *
 *   - The REQUEST PATH cannot. `corpus-measure.mjs` imports `node:fs` and
 *     `@supabase/supabase-js` at module scope, reads `.env.local` through
 *     `import.meta.url`, and ends in a top-level `await main()` behind an
 *     argv guard. Pulling a CLI script with all three into the Next server
 *     bundle to borrow one pure function is a build risk taken for a stylistic
 *     win. (`lib/admin/search.ts` does import `@/scripts/canonical-domain.mjs`,
 *     and that file is genuinely pure — no imports, no top-level await. The
 *     precedent is for pure scripts, and this one is not.)
 *
 *   - So it is copied ONCE, here, and held to the original by an assertion
 *     rather than by discipline: `evals/cache-capability-split.mjs` imports
 *     BOTH and asserts byte-equality over every distinct question in the live
 *     ledger plus a fixture set of adversarial spellings. That is exactly the
 *     `canonical-domain.mjs` / `canonical_domain()` arrangement this repo
 *     already chose for this shape, and CLAUDE.md's rule for it applies
 *     verbatim: **change one, change the other, run that.**
 *
 * ── RAW-NODE LOADABLE ───────────────────────────────────────────────────────
 *
 * Only `node:crypto`. No `@/` aliases, no extensionless relative imports, no
 * non-erasable syntax — the rules `scripts/check-eval-imports.mjs` enforces —
 * because the eval and both scripts load this file directly.
 */

/**
 * Bump when the MEANING of a stored answer changes under a fixed key.
 *
 * Not a version of this file. A version of the contract between a key and the
 * bytes it stands for: redaction rules, tool set, what `capabilities` gates.
 */
export const ANSWER_CACHE_KEY_VERSION = 1;

/**
 * Fold a question to its comparison key.
 *
 * A VERBATIM COPY of `normaliseQuestion` in `scripts/corpus-measure.mjs`,
 * including this docstring's reasoning, held equal by the eval. See the module
 * header for why the copy exists.
 *
 * NFKC first: the Lark client sends full-width punctuation from some IMEs, and
 * "？" and "?" must not be two questions. Then collapse whitespace, lowercase,
 * and drop trailing terminal punctuation only — NOT internal punctuation, which
 * carries meaning ("abc.com" must not become "abccom").
 */
export function normaliseQuestion(q: unknown): string {
  return String(q ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[?.!。？！]+$/u, "");
}

/**
 * The capability list, in the one spelling two identical sets must both reach.
 *
 * Four ways the same rights arrive looking different, all of them real:
 *
 *   ORDER      `employee_capabilities()` is a set-returning function with no
 *              ORDER BY, and a `Set` iterates in insertion order. Two people
 *              with identical rights can hand this two different orders on two
 *              requests. Sorted, so they cannot.
 *
 *   DUPLICATES a role grant and a person-level grant for the same capability
 *              can both come back. Deduped.
 *
 *   WHITESPACE / CASE
 *              A capability key typed into a migration or a console field can
 *              carry a trailing carriage return — PowerShell adds one when it
 *              pipes, and `"whitelist\r" === "whitelist"` being false has
 *              already cost this repo a silently-disabled access mode. Trimmed
 *              on BOTH ends including newlines, then lowercased.
 *
 *   UNKNOWN KEYS
 *              A capability added by a future migration that this file has
 *              never heard of is KEPT, not filtered. Filtering against a known
 *              list is the direction that fails open: a new capability would
 *              stop splitting the cache, and everybody holding it would share
 *              entries with everybody who does not. There is deliberately no
 *              allowlist here.
 *
 * The empty list is a legitimate value and is NOT the same as "no capabilities
 * supplied" — see `cacheKey`, which refuses the second rather than treating it
 * as the first.
 */
export function canonicalCapabilities(caps: Iterable<string>): string[] {
  const seen = new Set<string>();
  for (const raw of caps) {
    // `.trim()` removes newlines as well as spaces. The SQL side of this
    // (`answer_cache_canonical_caps` in 0111) uses an explicit
    // `[[:space:]]` regexp rather than `btrim` for exactly that reason —
    // Postgres's btrim() trims spaces and NOT newlines, which cost this repo
    // two silently-recreated website rows in migration 0012.
    const c = String(raw ?? "").trim().toLowerCase();
    if (c) seen.add(c);
  }
  // Default sort: code-unit order. Deliberately NOT localeCompare, which is
  // locale-dependent and would make the key differ between a Singapore laptop
  // and a Vercel container.
  return [...seen].sort();
}

/** A short stable name for a capability set, for logs, rows and screens. */
export function capabilityFingerprint(caps: Iterable<string>): string {
  return createHash("sha256")
    .update(canonicalCapabilities(caps).join(" "), "utf8")
    .digest("hex");
}

export interface CacheKeyInput {
  question: string;
  /** The asker's RESOLVED capabilities. Required — see the throw below. */
  capabilities: Iterable<string>;
  assistantKey: string;
  channelKey: string;
  clientIdHint?: string | null;
  /** Digest of the FULL assembled system prompt, appended blocks included. */
  promptDigest: string;
  keyVersion?: number;
}

/**
 * The cache key: one sha256 hex string.
 *
 * ── WHY THE MATERIAL IS BUILT THIS WAY ──────────────────────────────────────
 *
 * Every component is `JSON.stringify`'d before being joined. That is not
 * decoration: a question containing a newline, or a capability key containing
 * the separator, would otherwise let one field's content impersonate the next
 * field's boundary — two different inputs hashing to one key. JSON.stringify
 * escapes every control character and the quote, so no value can produce a raw
 * separator. Fields are emitted in a FIXED, named order rather than by object
 * iteration, so a future property added anywhere in the literal cannot silently
 * reorder the material and orphan the whole table.
 *
 * ── AND IT REFUSES AN ABSENT CAPABILITY SET ─────────────────────────────────
 *
 * `capabilities: undefined` is what the ask route passes to the reasoner for a
 * SERVICE CALLER, and it means "apply no redaction at all"
 * (`!capabilities || capabilities.has("client.money")` in tools.ts). If that
 * ever reached this function it would canonicalise to the empty list — the same
 * key a person with NO rights would produce — and the cache would then serve a
 * fully unredacted answer to the most restricted asker in the building. That is
 * a one-character mistake with the worst available blast radius, so it throws
 * here rather than being handled politely somewhere downstream.
 */
export function cacheKey(input: CacheKeyInput): string {
  if (input.capabilities === undefined || input.capabilities === null) {
    throw new Error(
      "answer-cache: capabilities is required. `undefined` means 'no redaction applied' " +
        "everywhere else in this codebase, and it would canonicalise to the same key as " +
        "'no rights at all'. Service callers must not reach this function — see cacheEligibility()."
    );
  }

  const caps = canonicalCapabilities(input.capabilities);

  const material = [
    ["v", String(input.keyVersion ?? ANSWER_CACHE_KEY_VERSION)],
    ["q", normaliseQuestion(input.question)],
    ["caps", caps.join(" ")],
    ["agent", String(input.assistantKey ?? "")],
    ["channel", String(input.channelKey ?? "")],
    ["client", input.clientIdHint ? String(input.clientIdHint) : ""],
    ["prompt", String(input.promptDigest ?? "")],
  ]
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join("\n");

  return createHash("sha256").update(material, "utf8").digest("hex");
}
