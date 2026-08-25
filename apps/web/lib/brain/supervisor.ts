// 16.F.10: the cascade takes the gateway's SecurityContext, not a bare
// BrainIdentity. `settle()` delegates to `isDepartmentReachable` in fanout.ts
// — never a second copy of the rule — so the two files must agree on what a
// reachability decision is made ABOUT, and the answer is now "the one object
// the gateway built" rather than "whichever of several loose facts a caller
// happened to have to hand".
import type { SecurityContext } from "./security-context.ts";
// `.ts` on a relative import, deliberately — the same reason access.ts and
// fanout.ts state for their own imports. `evals/supervisor.mjs` loads this
// module with raw Node, which does no extension resolution.
import { isDepartmentReachable } from "./fanout.ts";

/**
 * §16.F.4 — Deterministic supervisor. The review calls this the
 * *Cross-Department Orchestrator*; it is the same component, renamed in
 * place (`docs/ROADMAP.md`, struck 16.F.4).
 *
 * The item's own text, verbatim: **"Channel binding → rules → cheap
 * classifier, in that order. Never a full model call just to pick a
 * department — that is 11–16s spent before any data is touched."** A
 * three-step cascade, each step tried only if the previous one did not
 * resolve. This file is that cascade, plus the composition that keeps its
 * output honest: whatever a step proposes, the asker must actually be able
 * to reach it, or the answer is a refusal, not a guess.
 *
 * ── THE LIVE FACT THIS SHIPS AGAINST, MEASURED, NOT ASSUMED (2026-08-25) ────
 *
 * Re-verified live immediately before writing this file, the same discipline
 * `fanout.ts` (16.F.8, the immediately preceding wave) applied to its own
 * opening claim: `departments` 1 row ('maintenance', active), `assistants` 1
 * row ('mira', active, `department_key='maintenance'`), `channels` 3 rows —
 * `mira-lark`, `mira-api`, `mira-web` — every one BOUND (`assistant_key`
 * non-null), **zero** with `assistant_key is null`. `assistant_links` still 0
 * rows. There is genuinely nothing to route BETWEEN yet: every real channel
 * today already names its agent, so step 1 alone correctly answers every real
 * question in production right now, and steps 2 and 3 have no live routing
 * channel to fire against — the identical honest-scoping shape `fanout.ts`,
 * `assistant_links` (16.B.13) and `department.read.maintenance` (16.F.7) all
 * shipped against before this wave.
 *
 * ── STEP 1 — CHANNEL BINDING (16.F.1, migration 0147) ───────────────────────
 *
 * `channels.assistant_key` is nullable as of 0147: non-null means the door is
 * BOUND to one agent, and that agent's `assistants.department_key` already
 * fully answers "which department" with zero decision to make. NULL means the
 * door ROUTES — its agent (and therefore its department) is chosen elsewhere,
 * which is steps 2 and 3 below. **This is the entire real case today**: 0147's
 * own self-check asserts 0 routing channels exist, re-confirmed above, so
 * `decideFromChannelBinding` is provable against REAL data — every real
 * channel, not a fixture — and its own eval section does exactly that,
 * against live `channels`/`assistants` rows, not merely against itself.
 *
 * `decideFromChannelBinding` takes the two FACTS the caller already has
 * (`channels.assistant_key`, and that agent's own `department_key` — one
 * extra column on a table already being read, not a second round trip; see
 * `resolveChannel()` in `channels.ts`, which already embeds `assistants(...)`
 * on the identical query and could carry `department_key` too whenever this
 * is wired in), never a decision this function makes itself. That is
 * deliberate — the item's own words are "already fully answers... with zero
 * decision needed", and a function that re-derived the department from the
 * agent key via its own lookup would be a second, possibly-drifting copy of
 * what `assistants.department_key` already says once.
 *
 * ── STEPS 2 & 3 — CONSTRUCTED ONLY, THE SAME HONESTY fanout.ts APPLIES ──────
 *
 * No routing channel exists, so `decideFromRules` and the classifier step are
 * provable only against fixtures — a fake `DepartmentRule[]`, fake candidate
 * department keys, a fake `DepartmentClassifierCall`. Calling that a gap
 * would be the CP8 failure this repo has already been bitten by twice
 * (`docs/ARCHITECTURE_DECISION.md` and `fanout.ts`'s own header say the same
 * thing about their own untested-live halves) — there is nothing real for
 * either step to be tested against, and pretending otherwise would be the
 * defect, not fixing it.
 *
 * **No migration for the rule list.** The item's own text suggests
 * considering this, and the answer is the one `fanout.ts` already reached for
 * the identical reason: a rule table today would hold rows for departments
 * that do not exist, to be read by a routing channel that does not exist
 * either — `client.money`-gates-nothing shipped a second time, aimed at a
 * table instead of a column. `DepartmentRule[]` is a plain caller-supplied
 * array. The day 16.F.5 adds a second department AND a routing channel gets
 * built to route to it, rules worth keeping across a deploy earn a table;
 * until then a literal array in the caller is the honest size of the problem.
 *
 * ── REACHABILITY COMPOSITION: THE SAME CHECK fanout.ts ALREADY OWNS ─────────
 *
 * The item asks for one more property: a rule or classifier result naming a
 * department this asker cannot reach must not be handed back as a decision.
 * This file does not reimplement that test — it imports
 * `isDepartmentReachable` from `fanout.ts` (0129's `employee_reaches_department()`
 * read off the SAME already-resolved `BrainIdentity.capabilities`, no fresh
 * round trip, no second identity) and applies it, ONCE, in `settle()`, to
 * whatever any of the three steps proposes — not three separate call sites
 * that could drift, one shared gate all three funnel through.
 *
 * Applied uniformly, including to channel binding, which the item's own text
 * does not explicitly require — channel binding is "zero decision", not "zero
 * check". A door bound to Maintenance is still a department this specific
 * asker might not be permitted to address (16.B.11 level 1 is a per-person
 * capability, not a property of the door), and the same discipline that
 * refuses an unreachable rule/classifier result must refuse an unreachable
 * bound one too, for the identical reason. This is a superset of what was
 * asked, at zero extra cost — `settle()` already exists for the other two
 * steps — and it is what makes the module's own contract a single sentence:
 * **this function never returns a department the asker cannot reach, no
 * matter which step produced it.**
 *
 * On a proposal that fails reachability, the cascade does **not** fall
 * through to the next step. Silently trying a different department because
 * the "right" one is unreachable would itself be a correctness bug — it would
 * answer a Sales question out of Maintenance because Maintenance happened to
 * be reachable, which is worse than refusing. The item's own words are
 * "refused instead, and said so" — refused, not rerouted.
 *
 * ── WHY THE CLASSIFIER IS INJECTED, THE SAME SHAPE AS fanout.ts's DISPATCHER
 *
 * `DepartmentClassifierCall` is supplied by the caller, exactly like
 * `DepartmentDispatcher` in `fanout.ts`, and for the same two reasons stated
 * there: this file must stay raw-Node loadable (so `evals/supervisor.mjs` can
 * test the cascade logic with no live model call and no database), and there
 * is no real multi-department population to classify between today, so a
 * "real" implementation shipped now would only ever be exercised against
 * fixture department keys anyway — testing nothing a fixture does not already
 * test, the identical restraint `fanout.ts`'s own header applies to declining
 * to build a real `DepartmentDispatcher`.
 *
 * ── ROUTER.TS'S CLASSIFIER: REUSED WHERE THE SHAPES AGREE, NOT WHERE THEY DON'T
 *
 * Investigated before writing this, not assumed. `routeQuestion()`
 * (`lib/brain/router.ts`) is a DIFFERENT axis of the identical mechanism —
 * MODEL TIER (simple/standard/hard), not DEPARTMENT — and its output
 * vocabulary is a fixed 3-word `LABELS` array baked into `extractLabel`'s
 * closure. Department keys are dynamic (one today, more once 16.F.5 lands),
 * so the literal function cannot be called and reinterpreted: a `Tier` is not
 * a `departmentKey`, and the two questions are orthogonal — a `hard` question
 * can belong to any department, a `simple` one too. Calling `routeQuestion`
 * and repurposing its answer would be a category error, not reuse.
 *
 * What DOES reuse, and where it lives once this is actually wired in
 * (deliberately not built here — see the raw-Node loadability point above):
 *
 *   * `resolveProviderForTier("cheap")` — router.ts's own cheap-tier
 *     resolution is generic, not tier-specific in what it does (find the
 *     cheap chain, hand back a provider); a real `DepartmentClassifierCall`
 *     should call the identical function, never a second hardcoded provider
 *     pick.
 *   * The two rules router.ts's own header calls out as "learned from getting
 *     it wrong in production" — CONTENT BEATS REASONING, and WITHIN A TEXT
 *     THE LAST MENTION WINS. These are facts about how a reasoning model
 *     (Kimi) answers a forced-choice classification prompt, not facts about
 *     the tier vocabulary specifically, so they apply unchanged to a
 *     department-shaped question. `extractDepartmentLabel` below is that
 *     exact pattern, generalised from a fixed 3-word array to an arbitrary
 *     candidate list, so a real implementation calls THIS function rather
 *     than re-deriving the same two rules a third time.
 *   * The `maxTokens`/`deadlineAt` discipline — 512, never 8 or 64 (a
 *     documented trap: a reasoning model's first output tokens are spent
 *     thinking, in a separate channel, and a tight cap truncates it before it
 *     ever reaches the word) — belongs to whoever builds the real
 *     `DepartmentClassifierCall`, for the identical reason.
 *
 * What is genuinely NEW rather than reused: the fail-to-safe-default
 * direction. `routeQuestion` "fails to medium, ALWAYS", because medium is a
 * safe middle tier for any question. There is no department-shaped
 * equivalent of "medium" — guessing a department on a classifier error or an
 * unrecognised label would mean asking one department's agent a question that
 * may genuinely belong to another, which is not safe the way an
 * over-provisioned model call is safe. So `decideFromClassifier` fails to
 * `null` (this step did not resolve), never to a guessed department key, and
 * the cascade's own overall failure mode is `verdict: "undecided"` — an
 * honestly-named absence a caller must handle, not a silent default.
 *
 * ── NOT WIRED INTO THE LIVE ASK ROUTE, AND WHY THAT IS NOT A TRIVIAL GAP ────
 *
 * Checked, not assumed: `app/api/brain/ask/route.ts` resolves `assistantKey`
 * FIRST — `body.assistantKey ?? BUILT_IN_ASSISTANT_KEY` — and only THEN calls
 * `resolveChannel(supabase, assistantKey, kind)` to find the door. That is
 * backwards from what step 1 needs: this cascade starts from the DOOR and
 * asks which agent stands behind it, exactly the direction `channels.ts`'s
 * own header says the code cannot travel today ("Both live callers work
 * around that by hardcoding the string 'mira'"). Wiring step 1 in — even
 * though it would be a no-op for every existing channel, all of which are
 * bound — would mean changing the ORDER `/api/brain/ask` resolves an agent
 * in, not adding an unused branch beside it, so it fails the item's own bar
 * for "trivial, safe, no-op-for-every-existing-channel" wiring. Shipped
 * unwired instead, matching `fanout.ts`'s own restraint exactly.
 *
 * Wiring this in for real most likely needs the same two triggers
 * `fanout.ts`'s header names for itself, because they are the same
 * prerequisite seen from two ends of one mechanism: **16.F.5**, a second
 * department (so the classifier's candidate list is not a fixture and a
 * routing channel has somewhere to route to), or a routing channel actually
 * being created in `channels` (`assistant_key is null`) with a real
 * `DepartmentClassifierCall` built per the reuse notes above. Either way, the
 * caller supplies the classifier — this file will never import
 * `@/lib/brain/llm` itself, the same reason `fanout.ts` will never import
 * `reasoner.ts`/`tools.ts`.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SupervisorMethod = "channel_binding" | "rule" | "classifier";
export type SupervisorVerdict = "decided" | "refused" | "undecided";

/**
 * What the caller already knows about the door this question arrived
 * through. Both fields are FACTS the caller reads off `channels` (and, when
 * bound, the joined `assistants` row) — never a decision this module makes.
 */
export interface ChannelBindingFacts {
  /** `channels.assistant_key` for this door. Null means the door ROUTES (16.F.1). */
  boundAgentKey: string | null;
  /**
   * The bound agent's own `assistants.department_key`. Only meaningful when
   * `boundAgentKey` is non-null; a caller that somehow has one without the
   * other has a caller bug (see `decideFromChannelBinding`'s own guard) and
   * this function fails closed rather than trusting either field alone.
   */
  boundAgentDepartmentKey: string | null;
}

/** A deterministic, no-model-call rule for step 2 — see this file's header for why this is a plain array, not a table. */
export interface DepartmentRule {
  departmentKey: string;
  /**
   * Matched case-insensitively as a WHOLE WORD/PHRASE against the question —
   * never a bare substring, which is how "ask sales" would also fire on
   * "wholesales" or "salesforce integration". A closed, explicit list per
   * rule rather than a single regex per department: writing "sales" and "the
   * sales team" as two keywords is clearer than one hand-built alternation,
   * and a typo in one keyword does not silently widen the others.
   */
  keywords: readonly string[];
}

/** Raw text back from a cheap-tier model call — unparsed, so `extractDepartmentLabel` is the one place parsing happens. */
export interface ClassifierResponse {
  content: string;
  reasoning?: string;
}

/**
 * Injected by the caller — the same DI shape as `DepartmentDispatcher` in
 * `fanout.ts`, for the identical reason (see this file's header). A real
 * implementation calls `resolveProviderForTier("cheap")` and returns whatever
 * the model said, raw; this module does the parsing.
 */
export type DepartmentClassifierCall = (
  question: string,
  candidates: readonly string[]
) => Promise<ClassifierResponse>;

export interface ClassifyStep {
  /** The full candidate set — NEVER pre-filtered to what this asker can reach; see this file's header for why filtering first would let a wrong-but-reachable department silently win. */
  candidates: readonly string[];
  call: DepartmentClassifierCall;
}

export interface SupervisorInput {
  question: string;
  channel: ChannelBindingFacts;
  /** Omit or empty to skip step 2 entirely. */
  rules?: readonly DepartmentRule[];
  /** Omit to skip step 3 entirely — e.g. a caller that declines to spend a model call at all. */
  classify?: ClassifyStep;
}

export interface SupervisorDecision {
  verdict: SupervisorVerdict;
  /** Which step produced this — present whenever a step proposed anything, refused or decided alike. Absent only for "undecided", where no step proposed anything at all. */
  method?: SupervisorMethod;
  /** Present when verdict === "decided", and also on a "refused" produced by a step that DID name a department — see settle(). */
  departmentKey?: string;
  refusalReason?: "department_not_permitted" | "identity_not_allowed";
  refusalMessage?: string;
  /** Present only when verdict === "undecided". */
  undecidedReason?: string;
}

// ---------------------------------------------------------------------------
// STEP 1 — channel binding. Provable against REAL data; see evals/supervisor.mjs.
// ---------------------------------------------------------------------------

/**
 * If the door is bound, its agent's department IS the decision — no further
 * step runs. Returns null when the door routes (`boundAgentKey` is null) OR
 * when the caller's two facts disagree with each other (one set, the other
 * not) — the second case should not be reachable given the real schema (a
 * bound channel's agent always has a non-null `department_key`, NOT NULL
 * since 0129), but this fails closed on it rather than trusting either field
 * alone, the same "cannot happen, guarded anyway" discipline `access.ts`
 * applies to `reaches_assistant`'s own null case.
 */
export function decideFromChannelBinding(channel: ChannelBindingFacts): string | null {
  if (!channel.boundAgentKey || !channel.boundAgentDepartmentKey) return null;
  return channel.boundAgentDepartmentKey;
}

// ---------------------------------------------------------------------------
// STEP 2 — rules. Constructed-fixture only; see this file's header.
// ---------------------------------------------------------------------------

function matchesKeyword(question: string, keyword: string): boolean {
  const escaped = keyword.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return false;
  return new RegExp(`\\b${escaped}\\b`, "i").test(question);
}

/**
 * First matching rule wins — a closed, ordered list, the same "first match
 * in a closed vocabulary" shape `channels.ts`'s `KIND_ALIASES` and
 * `router.ts`'s `lastIn` both already use. No fuzzy matching, no scoring: a
 * rule either names this question or it does not, and ambiguity between two
 * rules is a rule-authoring problem to fix in the list, not something this
 * function tries to resolve by guessing which one was "more" meant.
 */
export function decideFromRules(question: string, rules: readonly DepartmentRule[]): string | null {
  const q = (question ?? "").trim();
  if (!q) return null;
  for (const rule of rules) {
    if (rule.keywords.some((k) => matchesKeyword(q, k))) return rule.departmentKey;
  }
  return null;
}

// ---------------------------------------------------------------------------
// STEP 3 — cheap classifier. The parsing is real and tested; the model call
// is injected. Constructed-fixture only for the same reason as step 2.
// ---------------------------------------------------------------------------

/**
 * `router.ts`'s `extractLabel`, generalised from a hardcoded 3-word array to
 * an arbitrary candidate list — see this file's header for why the literal
 * function cannot be reused but the two rules inside it must be. Both rules
 * carried over UNCHANGED:
 *
 *   1. CONTENT BEATS REASONING. A deliberating model's reasoning channel
 *      argues with itself before answering — "this could be sales, but it's
 *      really a maintenance question" contains "sales" while concluding
 *      "maintenance". The answer channel is authoritative whenever it says
 *      anything a candidate matches at all.
 *   2. WITHIN A TEXT, THE LAST MENTION WINS. A model that reasons through
 *      several candidates names the one it lands on last.
 *
 * Matching is case-insensitive substring-on-candidate (not word-boundary,
 * unlike `decideFromRules` — a department key is a single deliberately-chosen
 * token like "maintenance", not a phrase that could collide with an unrelated
 * word the way a keyword-list rule could), and a candidate not in the
 * supplied list can never be returned, mirroring `router.ts`'s own closed
 * `LABELS` array — this is not a free-text extraction, it validates against
 * exactly the departments the caller said were eligible.
 */
export function extractDepartmentLabel(
  content: string,
  reasoning: string | undefined,
  candidates: readonly string[]
): string | null {
  const lastIn = (text: string): string | null => {
    const lower = (text ?? "").toLowerCase();
    let best: string | null = null;
    let bestAt = -1;
    for (const c of candidates) {
      const needle = c.toLowerCase();
      if (!needle) continue;
      const at = lower.lastIndexOf(needle);
      if (at > bestAt) {
        bestAt = at;
        best = c;
      }
    }
    return best;
  };

  const fromContent = lastIn(content);
  if (fromContent) return fromContent;
  return reasoning ? lastIn(reasoning) : null;
}

/**
 * Runs the injected classifier and parses its answer. Never a full model call
 * for nothing: a blank question or an empty candidate list short-circuits
 * before `call` is invoked at all — the item's own "never spend a model call"
 * framing applied to this step's own edges, not only to the cascade skipping
 * this step entirely when a rule already resolved.
 *
 * Fails to `null` on ANY error — a rejecting `call`, or a response naming
 * nothing recognisable — never a guessed department. See this file's header
 * for why "fail to a safe default" has no department-shaped equivalent the
 * way `routeQuestion`'s "fail to medium" does.
 */
export async function decideFromClassifier(
  question: string,
  candidates: readonly string[],
  call: DepartmentClassifierCall
): Promise<string | null> {
  const q = (question ?? "").trim();
  if (!q || candidates.length === 0) return null;
  try {
    const response = await call(q, candidates);
    return extractDepartmentLabel(response.content, response.reasoning, candidates);
  } catch (err) {
    console.error("[supervisor] classifier call failed, deferring to undecided", err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// THE CASCADE, composed with reachability — one settle(), not three.
// ---------------------------------------------------------------------------

/**
 * Applies `isDepartmentReachable` (imported from `fanout.ts`, never
 * reimplemented) to whatever a step proposed. The ONLY place in this file
 * that decides "decided" vs "refused" — see this file's header for why this
 * runs uniformly across all three steps, including channel binding.
 */
function settle(security: SecurityContext, departmentKey: string, method: SupervisorMethod): SupervisorDecision {
  if (!isDepartmentReachable(security, departmentKey)) {
    return {
      verdict: "refused",
      method,
      departmentKey,
      refusalReason: "department_not_permitted",
      refusalMessage:
        `${method === "channel_binding" ? "This door is bound to" : "This question was matched to"} the ` +
        `${departmentKey} department, but you are not set up to ask it anything at all — your role does not ` +
        `have that standing, so no department could be chosen for you here.`,
    };
  }
  return { verdict: "decided", method, departmentKey };
}

/**
 * THE SUPERVISOR. Channel binding → rules → cheap classifier, in that order,
 * each tried only if the previous one produced nothing. See this file's
 * header for the full reasoning; this is the composition alone.
 */
export async function decideSupervisor(
  security: SecurityContext,
  input: SupervisorInput
): Promise<SupervisorDecision> {
  // Defensive, and should be unreachable via a real request path — the
  // top-level gate already refuses the whole request before anything
  // downstream (this cascade included) would be reached. Kept as its own
  // reason rather than folded into department_not_permitted, matching
  // `fanout.ts`'s `planFanout`'s identical guard and identical reasoning: this
  // is not "may not ask THIS department", it is "may not use the Brain at
  // all", a different, broader fact.
  if (!security.allowed) {
    return {
      verdict: "refused",
      refusalReason: "identity_not_allowed",
      refusalMessage: "This asker is not permitted to use the Brain at all, so no department could be chosen.",
    };
  }

  const bound = decideFromChannelBinding(input.channel);
  if (bound) return settle(security, bound, "channel_binding");

  const ruled = decideFromRules(input.question, input.rules ?? []);
  if (ruled) return settle(security, ruled, "rule");

  if (input.classify) {
    const classified = await decideFromClassifier(input.question, input.classify.candidates, input.classify.call);
    if (classified) return settle(security, classified, "classifier");
  }

  return {
    verdict: "undecided",
    undecidedReason:
      "no step resolved a department: the door routes (or is unbound), no rule matched the question, and " +
      "the classifier either was not run or named nothing recognisable",
  };
}
