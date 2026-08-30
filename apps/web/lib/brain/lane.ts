/**
 * THE LANE — ROADMAP 16.A.11.
 *
 * *"Three lanes, not two"* — the ADR and the blueprint describe a request that
 * needs no model at all, one that needs a model to answer, and one that
 * queues work (the task lane, ~5%, not reachable from this endpoint today).
 * 16.A.5 (answer cache) and 16.A.6 (fast-path router) were the item's own
 * examples of what builds the "no model" lane — but by the time this shipped,
 * 16.A.5 was done and 16.A.6 was still five unstruck sub-items, one of which
 * (16.A.6.5) is written EXPECTING this file's mechanism to already exist. So
 * the dependency runs from 16.A.6 to this, not the reverse.
 *
 * WHAT THIS IS NOT: `routing_label` (0096). That column answers "which TIER,
 * and why" — a question that only exists once a request has already been
 * decided to need a model. It stays null for both `static_answer` and
 * `cache_hit`, because neither picks a tier. `lane` is the question one level
 * up: did this request reach a model AT ALL.
 *
 * THE THREE LIVE VALUES, each one an existing branch in
 * `app/api/brain/ask/route.ts` (not invented for this file):
 *
 *   static_answer   `isIdentityQuestion()` — a fixed string, no model call.
 *                   `model_used = 'static:introduction'`.
 *   cache_hit       16.A.5's answer cache served a PREVIOUS model's answer —
 *                   no new model call this turn.
 *                   `model_used = CACHE_HIT_MODEL` ('cache:hit'),
 *                   `routing_label = 'cache-hit'`.
 *   model           a model actually ran this turn — the direct reasoner
 *                   (cache miss) or the dify branch. Includes
 *                   `model_used = 'deadline:exceeded'` (lib/brain/reasoners.ts):
 *                   the reasoner DID invoke a model and burned tool rounds
 *                   before its wall-clock budget ran out, so this is a
 *                   model-lane OUTCOME (a failure mode), not an absence of one.
 *
 * `fast_path` (16.A.6) IS NOW LIVE — this is the file this header said would
 * need the fourth string, and this is that change. `lib/brain/fast-path.ts`
 * produces it: one tool call against Postgres, resolved by a rule (not a
 * classifier) in `lib/brain/fast-path-rules.ts`, answered by a template, no
 * model anywhere in the path. Migration 0149 is the one-line `ALTER` this
 * header predicted — the mechanism did not change shape to gain a fourth
 * bucket, exactly as promised.
 */
export type Lane = "static_answer" | "cache_hit" | "model" | "fast_path";

/**
 * Every value a request can produce TODAY. Exhaustive — `route.ts` sets
 * `lane` at exactly the branches this list describes, and `evals/lane.mjs`
 * checks that migration 0148's (and now 0149's) CHECK constraint allows
 * exactly this set and nothing wider (the same parity discipline as
 * `canonical_domain()` / `canonical-domain.mjs`, and `TIME_SENSITIVE_TOOLS` /
 * `brainTools`).
 */
export const LIVE_LANE_VALUES: readonly Lane[] = ["static_answer", "cache_hit", "model", "fast_path"];

/**
 * The sentinel `model_used` values that name a no-model lane. Route.ts sets
 * `lane` directly at each branch rather than deriving it from these — this
 * export exists so migration 0148's backfill comment and
 * `scripts/lane-split-measure.mjs` (which cannot import this file — see its
 * own header for why the two literals are kept local there instead, the same
 * choice `scripts/shadow-sample.mjs` already made for these exact sentinels)
 * have one place that states the mapping in prose, checked by
 * `evals/lane.mjs` against the real literals in both files.
 */
export const STATIC_ANSWER_MODEL_SENTINEL = "static:introduction";

/**
 * The `model_used` sentinel for a fast-path answer (16.A.6) — mirrors
 * `STATIC_ANSWER_MODEL_SENTINEL` exactly, and for the same reason: a reader
 * of `ai_conversations.model_used` must be able to tell "no model ran" from
 * a real model id without cross-referencing `lane`. Distinct from
 * `static:introduction` on purpose — the two no-model paths answer
 * different questions (a fixed script vs. one row from Postgres) and a
 * dashboard splitting by `model_used` should be able to tell them apart too.
 */
export const FAST_PATH_MODEL_SENTINEL = "fast_path:template";

/**
 * The reasoner returned before ANY model answered — roadmap 15.0.4.
 *
 * `lastModel` used to be seeded from `provider.modelFor(tier)`, a compile-time
 * constant per adapter. No path returns it today: the one early return is
 * guarded by `round > 0`, so a real model id has always replaced it. 15.0.4
 * checked that and still asked for the fix, because **the seed is a wrong
 * answer waiting for a new early return** — and 16.A.5 was expected to add
 * exactly one.
 *
 * It did not, in the end: the answer cache lives in the route and records
 * `CACHE_HIT_MODEL`, so the constant never leaked. That is luck about where
 * the cache was built, not a property of this loop.
 *
 * So the seed is now null and this is what a return without a model reports.
 * "No model ran" becomes REPRESENTABLE rather than guessed — the same
 * distinction `confidence` NULL, `reaches_assistant` NULL and `result_rows`
 * all exist to preserve.
 */
export const NO_MODEL_SENTINEL = "model:none";
