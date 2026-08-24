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
 * `fast_path` — 16.A.6's not-yet-built router — is DELIBERATELY not a live
 * value. Emitting it from nowhere would be exactly the "control that renders
 * as configured, isn't" shape this repo keeps finding (`client.money`,
 * `model_providers.status`): a lane value with nothing behind it, reading as
 * built when it is not. `LIVE_LANE_VALUES` is the one place a fourth string
 * gets added when 16.A.6 ships its first real no-model answer; widening
 * migration 0148's CHECK constraint at that point is a one-line `ALTER`, not
 * a redesign — the mechanism (decide once, log on the conversation, read by a
 * GROUP BY) does not change shape to gain a third bucket.
 */
export type Lane = "static_answer" | "cache_hit" | "model";

/**
 * Every value a request can produce TODAY. Exhaustive — `route.ts` sets
 * `lane` at exactly the branches this list describes, and `evals/lane.mjs`
 * checks that migration 0148's CHECK constraint allows exactly this set and
 * nothing wider (the same parity discipline as `canonical_domain()` /
 * `canonical-domain.mjs`, and `TIME_SENSITIVE_TOOLS` / `brainTools`).
 */
export const LIVE_LANE_VALUES: readonly Lane[] = ["static_answer", "cache_hit", "model"];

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
