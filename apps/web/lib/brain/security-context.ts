import type { BrainIdentity, Capability, CapabilitySet, ToolNameSet } from "./access.ts";

// Re-exported so a file that already imports SecurityContext from here (most
// of `lib/brain/`) does not need a second import line from access.ts just for
// these two types — see 16.F.14's header in access.ts for what they are and
// why they live there. Type-only, so this re-export is erased at compile
// time and costs this file nothing at runtime: it stays loadable with no
// database, no settings cache and no Supabase client, exactly as before.
export type { CapabilitySet, ToolNameSet };

/**
 * §16.F.10 — "A SECURITY CONTEXT, derived once and carried everywhere."
 *
 * ── THE ITEM'S OWN PREMISE WAS HALF STALE, AND SAYING SO IS THE FIRST JOB ────
 *
 * 16.F.10 (written 2026-08-23, from the external review) says: *"`answerQuestion`
 * already takes **seven positional parameters**, which is how a caller passes
 * `capabilities` where `allowedTools` belonged and gates on the wrong thing."*
 *
 * **It does not, and has not since 2026-08-24.** §15.3.1 replaced that signature
 * with ONE options object (`AnswerQuestionOptions = Omit<ReasonerRequest,
 * "promptVersionId">`), and `reasoner.ts` has destructured a single `opts`
 * argument ever since. Checked before designing anything, because this
 * programme has repeatedly found items whose premise had already been fixed by
 * a neighbouring wave (16.A.7's latency claim, 16.F.2's already-done status,
 * 16.A.11's reversed dependency).
 *
 * **What survived the check is the interesting half, and it is worse than the
 * stale half made it sound.** Three real, live defects, all measured against
 * the source on 2026-08-25:
 *
 *   1. `firePrefetchForQuestion(conversationId, supabase, question,
 *      capabilities, allowedTools)` — **five positional parameters, of which
 *      the last two are BOTH `Set<string> | undefined`.** That is, verbatim,
 *      the shape the item describes, still alive at the one call site in
 *      `/api/brain/ask`. Swapping the two arguments compiles cleanly. It
 *      happens to fail CLOSED today (a tool-name set carries no
 *      `client.money`, and a capability set carries no `search_clients`), but
 *      "the wrong thing happens to be safe" is not a boundary — it is the
 *      `client.money`-gates-nothing shape with the polarity reversed.
 *
 *   2. **`undefined` fails OPEN for capabilities.** `tools.ts` reads
 *      `!capabilities || capabilities.has("client.money")`, so an OMITTED
 *      capability set means *show every field*, not *show none*. A call site
 *      that forgets the argument leaks money data under a note saying
 *      commercial values were removed — the exact 2026-08-18 incident
 *      CLAUDE.md records, reachable again by omission rather than by a missed
 *      key.
 *
 *   3. **The same derivation was hand-written at five call sites.** Four
 *      copies of `identity.isServiceCaller ? undefined : identity.capabilities`
 *      and one of `identity.isServiceCaller ? undefined : await
 *      allowedToolNames(...)`, all inside `route.ts`. The ONLY thing holding
 *      them in step was `evals/permission-order.mjs` **counting occurrences**
 *      — `capsHole.length === 4` — whose own failure text asks the next person
 *      to *"count this if a fifth call site is added"*. An occurrence count is
 *      a tripwire, not a type: it fires when the number changes and is silent
 *      when the fifth copy is written slightly differently.
 *
 * So the fix is not "stop using positional parameters" — that already
 * happened. It is: **derive the whole answer to "who is asking and what may
 * they see" exactly once, at the gateway, and carry it as one object**, so
 * there is no longer a pair of same-typed sibling arguments anywhere on the
 * request path for anyone to swap, drop, or re-derive differently.
 *
 * ── WHAT THIS IS NOT: A SECOND `BrainIdentity` ──────────────────────────────
 *
 * `access.ts` is the ONE resolver, and nothing here re-resolves anything. This
 * type WRAPS what `resolveIdentityFromContext()`, `resolveChannel()` and
 * `allowedToolNames()` already produced and applies the one rule that used to
 * be copied five times. `buildSecurityContext` issues no query, reads no
 * setting, and makes no permission decision of its own — give it the same
 * inputs twice and it returns the same thing, which is what makes it testable
 * with no database at all (`evals/security-context.mjs`).
 *
 * The division of labour, stated once so a future reader does not go looking
 * for a decision that is not here:
 *
 *   access.ts        WHO this is and WHAT they may do        (decides)
 *   channels.ts      WHICH door, agent and department        (decides)
 *   this file        carries both, unchanged, to everything downstream
 *
 * ── THE SIX FIELDS THE ROADMAP NAMES, AND THE TWO THAT ARE NOT FIELDS ───────
 *
 * The item asks for *"one object — user, department, agent, allowed tools,
 * allowed sources, redaction level"*. Four of those six are fields here. The
 * other two deliberately are not, and inventing them would have made this
 * object worse:
 *
 *   **"allowed sources" is ALREADY INSIDE `allowedTools`.** 16.B.12 (migration
 *   0117) made `assistant_permitted_tools()` intersect `assistant_tools` with
 *   `{t : sources(t) ⊆ assistant_sources(agent)}` — the source bound is a term
 *   in the tool set, not a parallel list. A second `allowedSources` field here
 *   would be a bound that nothing consults, which is precisely what
 *   `assistant_sources` WAS before 0117 (three rows, read only by the admin
 *   page that rendered them) and precisely what `client.money` was before 0046.
 *   A control that looks configured and enforces nothing is worse than an
 *   absent one.
 *
 *   **"redaction level" is a FUNCTION, not a stored field** — see
 *   `redactionLevel()` below. Storing it would create two facts that can
 *   disagree: `stripDeep`/`redactMoney` read `capabilities`, so a stored level
 *   saying `unredacted` beside a populated capability set would be a lie no
 *   code reads. One derivation, computed on demand from the one field that
 *   actually drives redaction, cannot drift — the `readFixtureDates()` rule
 *   applied to a boolean.
 *
 * ── SUBJECT vs TARGET, AND WHY THE SPLIT IS THE WHOLE OF 16.F.10.2 ──────────
 *
 * The fields fall into two groups with genuinely different propagation rules,
 * and conflating them is how rights get lost or invented one hop down:
 *
 *   THE SUBJECT — `employee`, `isServiceCaller`, `allowed`, `capabilities`.
 *   WHO is asking. Travels through every hop **verbatim**. `deriveForAgent()`
 *   copies these across without inspecting them; there is no code path that
 *   can add a capability to a derived context.
 *
 *   THE TARGET — `channelKey`, `agentKey`, `departmentKey`, `allowedTools`.
 *   WHICH agent this particular hop is addressed to, and what that agent may
 *   reach FOR this subject. These are per-hop by definition: a fan-out to a
 *   second department is aimed at a different agent, so carrying the first
 *   agent's key onward would make `tool_calls` attribution and every refusal
 *   message name the wrong agent.
 *
 * 16.F.10.2 says the context *"propagates through agent→agent calls
 * unchanged"* and that *"the receiving agent re-checks it rather than trusting
 * the caller"*. Read literally against a fan-out, "unchanged" cannot mean the
 * target half — the target is what changed. It means **the subject is carried,
 * not re-derived, and the target can only ever NARROW**:
 *
 *   `deriveForAgent(parent, target)` copies the subject verbatim and
 *   INTERSECTS `allowedTools`. Never a union, never a replacement. Hand it a
 *   wider tool set than the parent held and the result is still bounded by the
 *   parent — proven in `evals/security-context.mjs` by doing exactly that.
 *
 * That is what stops rights being INVENTED one hop down. What stops them being
 * LOST is the other half of the same function: the subject is copied whole
 * rather than rebuilt from whatever the caller remembered to pass, so a hop
 * cannot silently arrive with an empty capability set and a redaction level
 * that reads as "everything is fine".
 *
 * ── 16.F.10.1: THE MODEL CANNOT WIDEN IT ────────────────────────────────────
 *
 * *"It arrives as a parameter, not as prompt text, for the same reason
 * `promptVersionId` is an ID and never prompt text."*
 *
 * Three structural facts, each asserted rather than asserted-about:
 *
 *   1. **The model never holds a reference to a context.** The reasoner
 *      destructures `opts.security` ONCE, before the tool loop starts, into a
 *      `const`. Nothing inside the loop constructs, derives or reassigns one.
 *      A model turn produces exactly two things — free text and
 *      `call.arguments` — and neither is an input to any function in this file.
 *   2. **Construction is a closed set of call sites.** `buildSecurityContext`
 *      is called at the gateway and nowhere else on the live request path;
 *      `evals/permission-order.mjs` asserts the count and the position, and
 *      `evals/security-context.mjs` asserts that no file under
 *      `app/api/brain/` or `lib/brain/` constructs one from anything reachable
 *      from a tool call.
 *   3. **The object is frozen and owns its own Sets.** `Object.freeze` stops a
 *      field being reassigned; the Sets are COPIES, so mutating
 *      `identity.capabilities` after the fact — the one remaining aliasing
 *      route — changes nothing here. Proven both ways in the eval.
 *
 * Stated honestly: freezing does not make a `Set` immutable, so code holding
 * this object could still call `ctx.capabilities.add(...)`. That is a
 * reach-into-our-own-memory attack, not a model-widening one, and the model
 * has no reference to reach with. A defensive immutable-Set wrapper would buy
 * nothing against the threat this item names and would break every
 * `Set<string>` consumer downstream.
 *
 * ── 16.F.14 (2026-08-25): `capabilities` AND `allowedTools` ARE NO LONGER ──
 * ── THE SAME TYPE ────────────────────────────────────────────────────────
 *
 * The gap named above — "in principle the builder itself could still map one
 * onto the other" — is closed. `capabilities: CapabilitySet | undefined` and
 * `allowedTools: ToolNameSet | undefined` below are branded types
 * (`access.ts`, right after `Capability`): structurally still
 * `Set<Capability>`/`Set<string>` at runtime, nominally distinct at compile
 * time. The two lines inside `buildSecurityContext` that write these fields
 * can no longer be swapped and still compile — proven by temporarily
 * swapping them and reading `tsc`'s refusal; see the struck 16.F.14 entry in
 * `docs/ROADMAP.md` for the exact error text this produced.
 *
 * Scoped narrower than "brand everything permission-shaped" on purpose.
 * `answer-cache.ts`/`answer-cache-key.ts` take a bare `capabilities:
 * Iterable<string>` with no sibling `allowedTools`-shaped parameter beside
 * it — no swap is expressible there, so branding would narrow what they
 * accept for no hazard closed, and both already accept a `CapabilitySet`
 * unchanged (a branded set is still an `Iterable<string>`). `policy.ts`'s
 * `evaluateToolCallPolicies(policies, toolNames: Iterable<string>)` is
 * deliberately the same shape: a pure function proven against hand-built
 * fixtures that neither know nor care which kind of set fed them, per its
 * own header. `department-grants.ts`'s `Set<string>` holds department KEYS,
 * a different axis entirely (16.F.7), not a capability or a tool name.
 *
 * EVAL FIXTURES (`.mjs`) ARE DELIBERATELY NOT PART OF THIS BRANDING, and
 * that is a checked fact, not an oversight: `tsconfig.json`'s `include` is
 * `["**\/*.ts", "**\/*.tsx", ".next/types/**\/*.ts"]` — `.mjs` is outside it,
 * so neither `npm run typecheck` nor `npm run build` (which typechecks the
 * same way) ever sees an eval fixture. A brand is a compile-time-only
 * construct with zero runtime representation, so routing a fixture's plain
 * `new Set([...])` through `asCapabilitySet`/`asToolNameSet` would change
 * nothing about what runs or what is checked — pure churn across a dozen
 * files, for a suite that runs on every push, for a benefit that is
 * consistency rather than safety. `evals/security-context.mjs` §1's
 * behavioural assertion — building a context from fixtures that share no
 * member and confirming each lands in its own field — is kept for exactly
 * this reason: it is the one thing in this repo that still exercises
 * `buildSecurityContext`'s ACTUAL behaviour at runtime, typed or not, and it
 * is the check that would still fail if a future edit ever routed around the
 * type system with an `as any`.
 *
 * Plain types, one type-only relative `.ts` import, nothing non-erasable: raw
 * Node loads this file directly from `evals/security-context.mjs`, the same
 * arrangement `fanout.ts` and `lib/brain/eval-suite.ts` already rely on. The
 * new `CapabilitySet`/`ToolNameSet` import above is the same kind of
 * type-only, relative, `.ts`-extended import this file already made for
 * `BrainIdentity` — erased entirely by Node's type-stripping, so it adds no
 * runtime dependency on `access.ts` (and therefore none on `settings.ts` or
 * `supabase.ts`, which `access.ts` imports as VALUES).
 */

/**
 * What field-level redaction is doing for this request.
 *
 * Derived, never stored — see this file's header. `unredacted` is the
 * SERVICE-CALLER state and reads as alarming on purpose: it is exactly the
 * hole `evals/permission-order.mjs` §6 freezes as documented-and-intentional,
 * and naming it out loud is better than a boolean that reads as "fine".
 */
export type RedactionLevel = "unredacted" | "capability_filtered";

export interface SecurityContext {
  // ── THE SUBJECT. Carried verbatim through every hop. ──────────────────────
  /** The resolved person, or null for a machine caller / an unknown person under allow_all. Straight off `BrainIdentity`. */
  readonly employee: BrainIdentity["employee"];
  /**
   * n8n, Dify, the scheduled jobs and the eval suites — a request from our own
   * infrastructure that names NOBODY.
   *
   * Not merely "carried a valid service token": `serviceCallerExemption()` in
   * access.ts requires the token AND no identity hint, and CLAUDE.md records
   * why (the Lark webhook is trusted infrastructure that DOES name a person,
   * and exempting on the token alone silently disabled the whitelist for the
   * one channel it was built for).
   */
  readonly isServiceCaller: boolean;
  /** `BrainIdentity.allowed`. False here means the gateway already refused; nothing downstream should ever see such a context on the live path. */
  readonly allowed: boolean;
  /**
   * The asker's capabilities, for FIELD-level gating inside a tool result.
   *
   * **`undefined` means UNFILTERED, not "none".** `tools.ts` reads
   * `!capabilities || capabilities.has(...)`, so an absent set shows every
   * money field. That polarity is the reason this object exists: it is now
   * produced in exactly one place, by one rule, rather than by five ternaries
   * any one of which could be written without its `isServiceCaller ?` half.
   */
  readonly capabilities: CapabilitySet | undefined;

  // ── THE TARGET. Per-hop; may only ever be NARROWED by deriveForAgent(). ───
  /** The door this request arrived through — `mira-lark`, `mira-web`, `mira-api`. Null when built outside a channel (the prompt tester). */
  readonly channelKey: string | null;
  /** `channels.assistant_key`, read from the row rather than echoed back from the request — see `ResolvedChannel.agentKey`. */
  readonly agentKey: string | null;
  /**
   * `assistants.department_key` for `agentKey` — 16.B.11's level-1 subject.
   *
   * Read off the SAME `assistants` embed `resolveChannel` already makes, so it
   * costs no extra round trip on a pre-model path 16.B.16 measured at 301ms
   * per trip. Null only when no row was read (the fabricated-channel error
   * branch) or when no channel was involved at all.
   */
  readonly departmentKey: string | null;
  /**
   * Which tools this asker may be offered for THIS agent — `allowedToolNames()`'s
   * result, already bounded by the agent's own data sources (16.B.12).
   *
   * `undefined` means unrestricted, matching `ReasonerRequest.allowedTools`'s
   * long-standing contract. Same polarity trap as `capabilities`, same fix.
   */
  readonly allowedTools: ToolNameSet | undefined;

  // ── PROVENANCE. Not a permission input; it is how a trace says where a ────
  // ── context came from, and how the eval proves a hop was a derivation. ────
  /** Free-text label for where this context was built — `"brain/ask"`, `"admin/prompt-eval"`. Never read by a gate. */
  readonly origin: string;
  /** The parent's `origin` when this came from `deriveForAgent()`; null for a gateway-built context. */
  readonly derivedFrom: string | null;
}

/**
 * Copy a set, or pass `undefined` through untouched.
 *
 * The copy is the point. `allowedToolNames()` already returns a fresh set for
 * exactly this reason ("a caller that mutates the returned set must not be
 * editing the identity's own record of what this person may use") and
 * `identity.capabilities` does not — it is the live set the resolver built. So
 * this context takes its own, and a later mutation of either side cannot reach
 * across.
 *
 * `undefined` is preserved rather than normalised to an empty set, and that is
 * load-bearing: the two mean OPPOSITE things here (see `capabilities` above),
 * and a helper that "helpfully" returned `new Set()` for an absent input would
 * turn every service caller into a fully-redacted one — silently correct-looking
 * and wrong in the direction that breaks the digest workflows.
 *
 * GENERIC OVER THE BRAND (16.F.14), not a plain `Set<string>` in and out. This
 * is called on BOTH `CapabilitySet | undefined` and `ToolNameSet | undefined`
 * inputs below, and each call must give back the SAME branded type it was
 * handed — a `copySet` that quietly returned a plain `Set<string>` would
 * reopen exactly the hazard branding closes, one function away from the two
 * fields it copies. `new Set(source)` only knows it built a `Set<Capability>`
 * or a `Set<string>`, never that it carries the brand `T` already established
 * by the caller's own input type, so the cast is required — the SAME
 * "one cast at the point of construction" rule `asCapabilitySet`/
 * `asToolNameSet` follow in access.ts, applied here because this is a
 * legitimate second construction site (a COPY of an already-branded set,
 * never an origination from raw data).
 */
function copySet<T extends ReadonlySet<string>>(source: T | undefined): T | undefined {
  // `as unknown as T`, not `as T` — `tsc` refuses the direct cast ("neither
  // type sufficiently overlaps with the other"), because a generic `T` bound
  // only by `extends ReadonlySet<string>` is not known to be a Set at all
  // (a `ReadonlySet` implementation need not be constructible from
  // `new Set(...)`'s output). Going through `unknown` is the same two-step
  // every brand cast in this codebase takes at its one construction site
  // (`asCapabilitySet`/`asToolNameSet` in access.ts do the narrower version
  // of the same thing); `T` itself is what keeps this function honest about
  // which brand it received, so the caller — not this cast — decides what
  // comes back.
  return source === undefined ? undefined : (new Set(source) as unknown as T);
}

/**
 * THE GATEWAY CONSTRUCTOR. Called once per request, in `/api/brain/ask`,
 * immediately after `allowedToolNames()` — the first point where every input
 * exists.
 *
 * **The service-caller rule lives here and nowhere else now.** Both
 * `capabilities` and `allowedTools` go `undefined` for a machine caller, which
 * is what the four-plus-one hand-written ternaries in `route.ts` did between
 * them. Applying it here rather than at the call sites means a caller cannot
 * pass a tool set for a service caller by accident: `resolvedTools` is
 * DISCARDED in that case rather than trusted.
 *
 * Takes plain values rather than the whole `BrainIdentity` plus the whole
 * `ResolvedChannel` so it stays loadable and callable with no database, no
 * settings cache and no Supabase client — the same reason `fanout.ts` takes an
 * injected dispatcher instead of importing `reasoner.ts`.
 */
export function buildSecurityContext(input: {
  identity: BrainIdentity;
  /** `allowedToolNames()`'s result. Ignored for a service caller — see above. Undefined means "not resolved / unrestricted". */
  resolvedTools: ToolNameSet | undefined;
  channelKey?: string | null;
  agentKey?: string | null;
  departmentKey?: string | null;
  /** Where this was built. Shows up in traces and in the eval's construction-site census; never read by a gate. */
  origin: string;
}): SecurityContext {
  const { identity } = input;
  const serviceCaller = identity.isServiceCaller;

  return Object.freeze({
    employee: identity.employee,
    isServiceCaller: serviceCaller,
    allowed: identity.allowed,
    // THE ONE COPY OF THE RULE. Four hand-written copies of this ternary used
    // to sit in route.ts, held in step by an occurrence count in an eval.
    capabilities: serviceCaller ? undefined : copySet(identity.capabilities),
    channelKey: input.channelKey ?? null,
    agentKey: input.agentKey ?? null,
    departmentKey: input.departmentKey ?? null,
    // Same rule, same reason. A service caller is offered every tool, so a
    // resolved set handed in for one is discarded rather than honoured —
    // "trust the caller to have applied the exemption" is what produced five
    // copies of it in the first place.
    allowedTools: serviceCaller ? undefined : copySet(input.resolvedTools),
    origin: input.origin,
    derivedFrom: null,
  });
}

/**
 * A context for a caller that is deliberately UNRESTRICTED, with the reason
 * written down.
 *
 * Exists because omission used to be the way to say this, and omission fails
 * OPEN. The console's prompt tester called `answerQuestion({supabase,
 * question, clientIdHint, systemPrompt, tier})` with no `allowedTools` and no
 * `capabilities` at all — correct, deliberate ("what is under test is the
 * PROMPT... tools and capabilities are left unfiltered so the result measures
 * the prompt and not the administrator's own role") and completely invisible.
 * Nothing distinguished it from a call site that had simply forgotten.
 *
 * Now the exemption is a named function with a mandatory `reason`, so it is
 * greppable, countable, and impossible to reach by accident. `security` is a
 * required field on `ReasonerRequest`, so a new caller must choose.
 */
export function unrestrictedSecurityContext(reason: string, origin: string): SecurityContext {
  return Object.freeze({
    employee: null,
    // TRUE, and it is the honest value rather than a convenient one: this is
    // precisely the population `cacheEligibility` refuses ("a service caller's
    // answer is UNREDACTED — there is no fingerprint under which it is safe to
    // hand to a person") and the population `permission-order.mjs` §6 freezes
    // as the documented hole. Saying `false` here to look tidier would put an
    // unredacted answer on the cacheable side of that check.
    isServiceCaller: true,
    allowed: true,
    capabilities: undefined,
    channelKey: null,
    agentKey: null,
    departmentKey: null,
    allowedTools: undefined,
    origin: `${origin} (unrestricted: ${reason})`,
    derivedFrom: null,
  });
}

/**
 * 16.F.10.2 — ONE HOP. The subject travels verbatim; the target may only narrow.
 *
 * Used when this asker's question is dispatched onward to another agent — a
 * fan-out to a second department (`fanout.ts`), or a future agent→agent call.
 * The receiving side gets a context it can re-check rather than a bag of
 * arguments it has to trust.
 *
 * THE TWO PROPERTIES, both structural rather than a rule to remember:
 *
 *   NOTHING IS LOST. `employee`, `isServiceCaller`, `allowed` and
 *   `capabilities` are copied across without being inspected. There is no
 *   branch here that can drop a capability, and no parameter that can override
 *   one — the function's own signature has no way to express "give this hop
 *   different rights".
 *
 *   NOTHING IS INVENTED. `allowedTools` is the INTERSECTION of what the parent
 *   held and what the target agent offers. Hand this a wider set than the
 *   parent's and the result is still bounded by the parent's. The one
 *   asymmetry is `undefined`, which means unrestricted on both sides: an
 *   unrestricted parent narrowed by a concrete target set yields the target's
 *   set (a narrowing), and a concrete parent with an unrestricted target keeps
 *   the parent's (no widening). Both directions are asserted in the eval,
 *   because "intersection" is the kind of word that is easy to write and easy
 *   to implement backwards.
 *
 * Note what this does NOT do: it does not decide whether the hop is allowed.
 * `isDepartmentReachable()` (fanout.ts, level 1) and the receiving agent's own
 * checks do that, exactly as they do for a first-hop question. A derivation
 * that also decided reachability would be a second place deciding a fact
 * `resolve_access_context()` already answered.
 */
export function deriveForAgent(
  parent: SecurityContext,
  target: {
    agentKey: string | null;
    departmentKey: string | null;
    /** What the TARGET agent offers, from its own `allowedToolNames()`. Intersected, never substituted. Undefined = the target imposes no bound of its own. */
    allowedTools?: ToolNameSet | undefined;
    /** Carried through unchanged by default — the hop is still on the same door. */
    channelKey?: string | null;
  }
): SecurityContext {
  return Object.freeze({
    // THE SUBJECT, VERBATIM.
    employee: parent.employee,
    isServiceCaller: parent.isServiceCaller,
    allowed: parent.allowed,
    capabilities: copySet(parent.capabilities),

    // THE TARGET, NARROWED.
    channelKey: target.channelKey === undefined ? parent.channelKey : target.channelKey,
    agentKey: target.agentKey,
    departmentKey: target.departmentKey,
    allowedTools: intersectTools(parent.allowedTools, target.allowedTools),

    origin: parent.origin,
    derivedFrom: parent.origin,
  });
}

/**
 * The tool-set narrowing rule, on its own so the eval can exercise all four
 * combinations of present/absent directly rather than through a whole context.
 *
 * `undefined` means UNRESTRICTED on both sides, which is why this is not a
 * plain set intersection: intersecting "everything" with a concrete set has to
 * yield the concrete set, and a naive implementation treating `undefined` as
 * the empty set would yield nothing and silently disarm every downstream tool.
 */
export function intersectTools(
  parent: ToolNameSet | undefined,
  target: ToolNameSet | undefined
): ToolNameSet | undefined {
  if (parent === undefined && target === undefined) return undefined;
  if (parent === undefined) return copySet(target);
  if (target === undefined) return copySet(parent);
  // A legitimate THIRD construction site (access.ts's header names the
  // other two): this genuinely builds a NEW tool-name set from the
  // intersection, so it is cast once here rather than routed through
  // `asToolNameSet` — importing that function would be a VALUE import of
  // access.ts, pulling in `settings.ts`/`supabase.ts` at runtime, which is
  // exactly the dependency-free loadability this file's header says it is
  // built to avoid. The type-only import above costs nothing; a value one
  // would.
  const out = new Set<string>() as ToolNameSet;
  for (const name of target) if (parent.has(name)) out.add(name);
  return out;
}

/**
 * What redaction is doing for this context — DERIVED, never stored.
 *
 * One derivation, from the one field the redactor itself reads, so this cannot
 * disagree with what `stripDeep`/`redactMoney` actually do. A stored
 * "redaction level" beside a capability set is two facts that can drift, and
 * this repo has paid for that shape more than once (one `readFixtureDates()`,
 * one `canonical_domain()`, one filter inside `v_service_expiry`).
 */
export function redactionLevel(ctx: SecurityContext): RedactionLevel {
  return ctx.capabilities === undefined ? "unredacted" : "capability_filtered";
}

/**
 * Does this context carry a capability? The read the redactor makes, in the
 * one polarity that is correct.
 *
 * `undefined` capabilities means unfiltered, so this returns TRUE for an
 * absent set. Provided so a future caller reaches for this rather than writing
 * `!ctx.capabilities || ctx.capabilities.has(k)` from memory and getting the
 * `!` the wrong way round — which produces a check that refuses service
 * callers and passes everyone else.
 *
 * `capability: Capability`, not a bare `string` (16.F.14, found by the
 * compiler rather than by inspection) — `ctx.capabilities` is a
 * `CapabilitySet` now, so `.has()` itself already refused a plain string
 * once that branding landed. Tightening the parameter to match is not
 * optional polish: it is what makes a typo'd capability key a compile error
 * at this function's own call sites too, the same property branding gives
 * everywhere else.
 */
export function contextHasCapability(ctx: SecurityContext, capability: Capability): boolean {
  return ctx.capabilities === undefined || ctx.capabilities.has(capability);
}

/**
 * May this context call this tool? Same polarity rule, same reason as above.
 */
export function contextMayUseTool(ctx: SecurityContext, toolName: string): boolean {
  return ctx.allowedTools === undefined || ctx.allowedTools.has(toolName);
}
