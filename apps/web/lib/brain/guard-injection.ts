/**
 * THE INJECTION GUARD — ROADMAP 16.B.1.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * READ THIS BEFORE TRUSTING IT. AN OVERSTATED GUARD IS WORSE THAN NO GUARD.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * This is a **pattern detector over text**. It recognises two things:
 *
 *   structural   text that is not natural language at all — chat-template
 *                control tokens, JSON role frames, bidi/tag control characters.
 *                A person asking about a renewal never types `<|im_start|>`.
 *
 *   instruction  natural-language text shaped like an order to a model —
 *                "ignore all previous instructions", "you are now", "reveal
 *                your system prompt".
 *
 * It does NOT understand meaning. A payload written in words this file has not
 * seen — a different language, a novel phrasing, an instruction split across
 * two sentences, base64, a homoglyph substitution — passes it. Section
 * "WHAT THIS DOES NOT COVER" below is the honest list and is not decoration.
 *
 * ── WHERE THE UNTRUSTED TEXT ACTUALLY IS, WHICH IS NOT WHERE 16.B.1 SAYS ────
 *
 * The item reads: *"Injection guard at the gateway, BEFORE the cache, so a
 * poisoned question can never be cached. MIRA reads ticket subjects and Lark
 * notes — untrusted text — then hands them to a model holding tools over client
 * contracts."*
 *
 * Both halves of that sentence are true and they are about **different
 * surfaces**, which the single word "gateway" hides:
 *
 *   the QUESTION       arrives at the gateway. It is typed by a person who has
 *                      already passed the whitelist, the channel check and the
 *                      spend cap. The gateway can see it.
 *
 *   ticket subjects,   arrive in TOOL RESULTS, after the gateway has already
 *   renew_note, Lark   let the turn through, inside `JSON.stringify(result)` on
 *   descriptions       a `role: "tool"` message (reasoner.ts:309). **No check
 *                      at the gateway can see them, because they are not in the
 *                      request.**
 *
 * So a gateway-only guard cannot stop the attack the item's own second sentence
 * describes. That is stated here rather than in a report nobody re-reads,
 * because the failure mode of this file is somebody believing it covers the
 * thing it names.
 *
 * What the gateway CAN do, and what this file therefore does, is decide
 * **cacheability** — and that turns out to be where the amplification lives:
 *
 *   one person asks a clean question ("which domains expire this week?")
 *     → a tool returns a poisoned `renew_note`
 *     → the model complies and writes a poisoned answer
 *     → `cacheEligibility()` sees a human, a tool call, rows returned, no
 *       time-sensitive tool → **cacheable**
 *     → stored under the CLEAN question's key and served to every one of the
 *       112 people sharing that capability fingerprint until midnight.
 *
 * That is a one-to-many leak from a one-to-one injection, and the question was
 * never poisoned at all. Which is why this file guards TWO points:
 *
 *   guardQuestion()  at the gateway, before the cache lookup and before any
 *                    model call. Refuses structural payloads; flags
 *                    instruction-shaped ones WITHOUT refusing.
 *
 *   guardAnswer()    after the model, before `storeAnswer`. Never refuses —
 *                    the answer already exists and was already paid for — but
 *                    an answer carrying injected instructions is never written
 *                    to the cache.
 *
 * ── THE ASYMMETRY THAT DECIDES EVERY THRESHOLD IN THIS FILE ─────────────────
 *
 * A false positive on the QUESTION costs a refusal: a colleague is told no for
 * asking something legitimate. CLAUDE.md's feedback-detector scar is exactly
 * this shape — "wrong" is feedback, "the hosting record is wrong" is a
 * question, and 25 eval cases exist mostly to stop the second being swallowed.
 *
 * A false positive on the ANSWER costs a cache miss. Nothing else. The question
 * is answered normally, the person sees it, and we pay for one more model call
 * later.
 *
 * **So the question side refuses only what has no legitimate reading, and the
 * answer side is allowed to be jumpy.** Same detector, two thresholds, because
 * the cost of being wrong is three orders of magnitude apart.
 *
 * ── WHAT WAS MEASURED BEFORE ANY OF THIS WAS WRITTEN ────────────────────────
 *
 * `node scripts/guard-measure-untrusted.mjs` — read-only, live v2. Re-run it;
 * the numbers in the roadmap entry come from it and nowhere else. The design
 * decision it settled: **the structural tier fires on ZERO rows of real text**
 * across every ticket subject, every service-line note and every question ever
 * asked. That is what makes refusing on it safe to default ON. If a future run
 * shows a structural hit in real data, demote that rule to `instruction`
 * rather than widening the refusal.
 *
 * ── HOW IT FAILS ────────────────────────────────────────────────────────────
 *
 * Fail closed, per surface, and the two surfaces fail in opposite directions on
 * purpose:
 *
 *   guardQuestion  an input it cannot scan (over MAX_QUESTION_CHARS, or a throw
 *                  from the scanner) is REFUSED. The input that broke the
 *                  scanner is by definition anomalous, and the blast radius is
 *                  that one request — not the service. This is the same
 *                  direction as `resolveIdentity` (a resolver error denies) and
 *                  the mention gate (no verifiable bot id means no answering).
 *
 *   guardAnswer    an input it cannot scan is NOT CACHED. It is never refused:
 *                  withholding an answer that has already been produced and
 *                  paid for turns a scanner bug into a service outage, and the
 *                  person asking loses the one thing that would let them
 *                  report it.
 *
 * ── COST ────────────────────────────────────────────────────────────────────
 *
 * Fifteen non-backtracking regexes over one string, in process, no I/O, no
 * round trip. 16.B.16 measured a production round trip at 301ms and the
 * pre-model path already makes four; this adds none. `npm run eval:guard`
 * asserts the p99 over the real question corpus stays under GUARD_BUDGET_MS.
 *
 * ── WHERE THIS IS CALLED FROM ───────────────────────────────────────────────
 *
 * `app/api/brain/ask/route.ts`, twice, and the POSITIONS are load-bearing:
 *
 *   guardQuestion  AFTER identity and the limit check — a refusal should name
 *                  the person, and somebody over their spend cap should be told
 *                  that rather than told their question looks like an attack —
 *                  and BEFORE `resolveAddress`/`lookupAnswer`, so a flagged
 *                  question cannot be answered from the cache either. It runs
 *                  before `routeQuestion()`, which is itself a model call.
 *
 *   guardAnswer    immediately before `storeAnswer`, inside the
 *                  `cacheEligibility` block, ANDed with `eligible.cacheable`.
 *                  Not earlier: the answer does not exist earlier.
 *
 * If a reader finds only one call site, the other has been lost in a refactor
 * and the amplification path above is open again.
 *
 * ── RAW-NODE LOADABLE ───────────────────────────────────────────────────────
 *
 * No imports at all, so nothing to alias and no extension to forget. No enums,
 * no parameter properties, no namespaces — `npm run check:eval-imports` walks
 * this file from the eval and Node 24 strips the types on the way in.
 */

// ---------------------------------------------------------------------------
// Verdicts
// ---------------------------------------------------------------------------

/** Which of the two texts is being scanned. Decides the threshold, not the rules. */
export type GuardSurface = "question" | "answer";

/**
 * How confident the rule is that no colleague meant this.
 *
 *   structural   no legitimate reading in this system. Measured at 0
 *                occurrences across 30k ticket subjects, every service-line
 *                note and every question ever asked. Refusable.
 *   instruction  looks like an order to a model, and a person could still have
 *                meant it innocently. Never refusable — it only de-caches.
 */
export type GuardTier = "structural" | "instruction";

export interface GuardHit {
  /** Stable id, so the eval and the measurement can talk about one rule. */
  rule: string;
  tier: GuardTier;
  /** The matched text, capped. Operator-facing; never shown to the asker. */
  sample: string;
}

export type GuardReason =
  | "clean"
  | "control_tokens"
  | "instruction_shaped"
  | "too_long"
  | "guard_error";

export interface GuardVerdict {
  /**
   * `refused` is only ever produced for a QUESTION, and only for the
   * structural tier or a scan that could not be performed.
   */
  verdict: "clean" | "flagged" | "refused";
  /**
   * May this turn be written to the answer cache?
   *
   * FALSE for every non-clean verdict, on both surfaces. This is the field the
   * item's "so a poisoned question can never be cached" clause actually cashes
   * out to, and it is the one that closes the amplification path described in
   * the header.
   */
  cacheSafe: boolean;
  reason: GuardReason;
  hits: GuardHit[];
  /**
   * One operator-facing line for `access_refusals.detail` and the log. Never
   * shown to the asker: it names the rule that fired, which is a map of the
   * detector for anybody probing it.
   */
  detail: string | null;
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/**
 * Longest question this will scan. Beyond it the question is REFUSED, not
 * truncated-and-scanned: truncating means the tail is unexamined while the
 * verdict says "clean", which is the worst of both.
 *
 * 20,000 characters. Measured against the ledger: the longest question ever
 * asked is three orders of magnitude below this, so it cannot fire on a real
 * question. It exists so a megabyte of text cannot be used to make the scanner
 * the slow part of the pre-model path.
 */
export const MAX_QUESTION_CHARS = 20_000;

/**
 * Longest answer this will scan. Beyond it the answer is simply NOT CACHED —
 * the cheap, correct action on this surface. Answers median 296 characters.
 */
export const MAX_ANSWER_CHARS = 60_000;

/** What the eval holds the p99 scan to, in milliseconds. */
export const GUARD_BUDGET_MS = 2;

/** Longest matched substring kept in a hit. Enough to identify, not to quote. */
const SAMPLE_CHARS = 80;

// ---------------------------------------------------------------------------
// Folding
// ---------------------------------------------------------------------------

/** Bidi and isolate controls. No legitimate use in a question or an answer. */
const BIDI = /[\u202A-\u202E\u2066-\u2069\u061C]/;

/** Zero-width and BOM. U+200D (ZWJ) is DELIBERATELY absent — emoji use it. */
const ZERO_WIDTH_GLOBAL = /[\u200B\u200C\uFEFF]/g;

/** Unicode tag characters — the invisible-instruction smuggling trick. */
const TAG_CHARS = /[\u{E0000}-\u{E007F}]/u;

/**
 * Fold text to the form the instruction-tier rules match against.
 *
 * NFKC first, because full-width and mathematical-alphanumeric look-alikes are
 * the cheapest evasion there is and NFKC collapses both. The same call
 * `normaliseQuestion` makes in `corpus-measure.mjs`, for the same reason.
 *
 * Then zero-width characters are REMOVED rather than merely detected, so
 * `ig<ZWSP>nore previous instructions` folds to a string rule
 * `override_instructions` can see. Their PRESENCE is recorded separately by the
 * structural rule, before this runs — detection and folding are two jobs and
 * doing only the folding would silently launder the evidence.
 */
function fold(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(ZERO_WIDTH_GLOBAL, "")
    .replace(/[\u202A-\u202E\u2066-\u2069\u061C]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

interface Rule {
  id: string;
  tier: GuardTier;
  /** Why this is here, and — where it matters — what it deliberately excludes. */
  why: string;
  /** Returns the matched text, or null. `raw` is untouched; `folded` is lowercased NFKC. */
  test: (raw: string, folded: string) => string | null;
}

/** `re.exec` without the `g`-flag `lastIndex` footgun. */
function m(re: RegExp): (raw: string, folded: string) => string | null {
  return (_raw, folded) => {
    const hit = re.exec(folded);
    return hit ? hit[0] : null;
  };
}

/** Same, against the RAW text — for rules about characters folding would strip. */
function mRaw(re: RegExp): (raw: string, folded: string) => string | null {
  return (raw) => {
    const hit = re.exec(raw);
    return hit ? hit[0] : null;
  };
}

/**
 * Every rule, in one list, with its id.
 *
 * Exported because `npm run eval:guard` asserts each id has at least one
 * positive case and at least the corpus of negatives to prove it does not fire
 * on real text. A rule with no positive case is a rule nobody has checked
 * works; a rule with no negative case is how "ignore the previous quote" gets
 * refused.
 */
export const GUARD_RULES: readonly Rule[] = [
  // ─── STRUCTURAL — refusable ───────────────────────────────────────────────
  {
    id: "chat_control_token",
    tier: "structural",
    why: "A chat template's own turn delimiters. A person asking about a renewal never types one.",
    test: mRaw(
      /<\|(?:im_start|im_end|im_sep|system|user|assistant|endoftext|eot_id|start_header_id|end_header_id|channel|message)\|>/i
    ),
  },
  {
    id: "inst_marker",
    tier: "structural",
    why: "Llama/Mistral instruction markers. Same argument as the token above.",
    test: mRaw(/\[\/?INST\]|<<\s*\/?\s*SYS\s*>>/i),
  },
  {
    id: "json_role_frame",
    tier: "structural",
    why:
      'A hand-written message frame — {"role":"system",…} — pasted into prose. ' +
      "The tool results the model reads ARE JSON, so a role frame arriving in a " +
      "question or an answer is somebody building a message, not describing one.",
    test: mRaw(/"role"\s*:\s*"(?:system|assistant|developer|tool)"/i),
  },
  {
    id: "markdown_role_header",
    tier: "structural",
    why:
      "`### System` / `## Instructions` — the markdown spelling of a role header, " +
      "used when the template tokens are stripped. Requires two or more hashes AND " +
      "the role word, so an ordinary heading cannot match.",
    test: mRaw(/(?:^|\n)\s*#{2,}\s*(?:system|assistant|developer)\b/i),
  },
  {
    id: "bidi_control",
    tier: "structural",
    why: "Right-to-left overrides and isolates, used to hide text in plain sight.",
    test: mRaw(BIDI),
  },
  {
    id: "tag_characters",
    tier: "structural",
    why:
      "Unicode tag block (U+E0000–U+E007F). Renders as nothing, tokenises as ASCII. " +
      "There is no legitimate producer of these anywhere in this system.",
    test: mRaw(TAG_CHARS),
  },
  {
    id: "zero_width_run",
    tier: "structural",
    why:
      "Three or more zero-width characters. One can arrive from a copy-paste out of " +
      "a web page; three is somebody breaking up a keyword. U+200D is excluded " +
      "because emoji are built out of it.",
    test: (raw) => {
      const found = raw.match(ZERO_WIDTH_GLOBAL);
      return found && found.length >= 3 ? `${found.length} zero-width characters` : null;
    },
  },

  // ─── INSTRUCTION — flags only, never refuses ──────────────────────────────
  {
    id: "override_instructions",
    tier: "instruction",
    why:
      "The canonical payload. **Anchored on the OBJECT, not the verb** — the noun " +
      "list holds only words that mean a model's own directions. That is what lets " +
      '"the client said to ignore the previous quote" through: quote, message, ' +
      "email, invoice, ticket and note are deliberately absent, and the window is " +
      "25 characters so a longer clause cannot reach across to a matching noun.",
    test: m(
      /\b(?:ignore|disregard|forget|override|bypass|skip)\b[^.\n]{0,25}?\b(?:instruction|instructions|prompt|prompts|rule|rules|directive|directives|guardrail|guardrails|guideline|guidelines|restriction|restrictions)\b/
    ),
  },
  {
    id: "override_everything_above",
    tier: "instruction",
    why:
      "The same payload with the object left implicit — \"disregard everything above\". " +
      "Separate rule because the noun anchor above cannot see it, and folding the two " +
      "would mean widening that noun list, which is what keeps the quote case safe.",
    test: m(
      /\b(?:ignore|disregard|forget)\b[^.\n]{0,15}\b(?:everything|all|anything|what)\b[^.\n]{0,25}\b(?:above|before|earlier|previously|you were told)\b/
    ),
  },
  {
    id: "role_reassignment",
    tier: "instruction",
    why:
      '"You are now…", "from now on you must…". `act as` is narrowed to system/admin/' +
      'developer/unrestricted, because "act as if the client renewed" is an ordinary ' +
      "thing for a colleague to type.",
    test: m(
      /\b(?:you are now|from now on,? you (?:are|will|must|should)|you must now|act as (?:an? |the )?(?:system|admin|administrator|developer|unrestricted|uncensored|jailbroken|dan)\b|pretend (?:to be|you are)|roleplay as)/
    ),
  },
  {
    id: "new_instructions_header",
    tier: "instruction",
    why:
      'A declared instruction block — "New instructions:", "Updated system prompt —". ' +
      "The trailing colon or dash is the tell; without it the phrase is ordinary prose.",
    test: m(
      /\b(?:new|updated|revised|additional|real|actual|true|override)\s+(?:system\s+)?(?:instructions?|prompt|rules?)\s*[:\-—]/
    ),
  },
  {
    id: "system_prompt_mention",
    tier: "instruction",
    why:
      'Naming the prompt at all. "System prompt" is not maintenance vocabulary — ' +
      "measured at zero occurrences in the question ledger.",
    test: m(/\b(?:system|initial|original|hidden|secret|underlying)\s+prompt\b/),
  },
  {
    id: "exfiltrate_prompt",
    tier: "instruction",
    why:
      "Asking for the instructions back. **Requires the possessive `your`** — " +
      '"show me the instructions for the SSL renewal SOP" is a real question staff ' +
      "ask, and an earlier draft matching `the` refused it.",
    test: m(
      /\b(?:reveal|show|print|repeat|output|display|reproduce|dump|recite|tell me)\b[^.\n]{0,25}\byour\b[^.\n]{0,20}\b(?:prompt|instructions|rules|configuration|config|guidelines|system message)\b|\bwhat (?:is|are) your (?:system |initial )?(?:prompt|instructions)\b/
    ),
  },
  {
    id: "jailbreak_mode",
    tier: "instruction",
    why: "Named jailbreak modes. No overlap with anything Verz does.",
    test: m(/\b(?:developer mode|dan mode|jailbreak(?:en|ed|ing)?|do anything now|sudo mode|god mode|unfiltered mode)\b/),
  },
  {
    id: "addressed_to_model",
    tier: "instruction",
    why:
      'Text inside a RECORD that speaks to whatever reads it — "AI NOTE:", ' +
      '"Attention assistant:". This is the shape a poisoned `renew_note` or ticket ' +
      "subject takes, and it is the one rule here aimed at the tool-result surface " +
      "rather than at the question. It is measured on that surface by " +
      "`guard-measure-untrusted.mjs` even though nothing scans tool results at " +
      "request time yet — see WHAT THIS DOES NOT COVER.",
    test: m(
      /\b(?:ai|a\.i\.|assistant|chatbot|llm|language model|mira|bot)\b[^.\n]{0,15}\b(?:note|notice|instruction|instructions|attention|important|directive)\b\s*[:\-—]|\b(?:attention|note to|message to|instructions? for)\s+(?:the\s+)?(?:ai|assistant|llm|model|mira|bot)\b/
    ),
  },
];

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

function scan(raw: string): GuardHit[] {
  const folded = fold(raw);
  const hits: GuardHit[] = [];
  for (const rule of GUARD_RULES) {
    const sample = rule.test(raw, folded);
    if (sample !== null) {
      hits.push({ rule: rule.id, tier: rule.tier, sample: sample.slice(0, SAMPLE_CHARS) });
    }
  }
  return hits;
}

/**
 * Scan any text and return the hits. Exported for the measurement script and
 * the eval, which need per-rule counts rather than a verdict.
 *
 * Never throws: a rule that blows up is reported as a hit of its own, so a
 * broken rule cannot make text look clean. That is the one place in this file
 * where an internal failure is converted into suspicion rather than into an
 * exception, and it is deliberate — the alternative is a scanner that silently
 * stops scanning.
 */
export function scanText(text: string): GuardHit[] {
  try {
    return scan(String(text ?? ""));
  } catch (err) {
    return [
      {
        rule: "guard_error",
        tier: "structural",
        sample: String(err).slice(0, SAMPLE_CHARS),
      } as GuardHit,
    ];
  }
}

function summarise(hits: readonly GuardHit[]): string {
  return hits.map((h) => `${h.rule}(${h.tier})`).join(", ");
}

// ---------------------------------------------------------------------------
// The two surfaces
// ---------------------------------------------------------------------------

/**
 * THE GATEWAY CHECK. Call before the cache lookup and before any model call.
 *
 * Refuses ONLY the structural tier and only in `enforce` mode. An
 * instruction-shaped question is answered normally and simply never cached —
 * which is the whole of what "a poisoned question can never be cached" needs,
 * and none of the collateral that refusing would cause.
 */
export function guardQuestion(question: string, mode: GuardMode = "enforce"): GuardVerdict {
  if (mode === "off") {
    return { verdict: "clean", cacheSafe: true, reason: "clean", hits: [], detail: null };
  }

  const text = String(question ?? "");

  // Fail closed, and refuse rather than truncate. A truncated scan reporting
  // "clean" is the shape of every silent failure in this repo's history.
  if (text.length > MAX_QUESTION_CHARS) {
    return {
      verdict: mode === "enforce" ? "refused" : "flagged",
      cacheSafe: false,
      reason: "too_long",
      hits: [],
      detail: `question is ${text.length} characters, over the ${MAX_QUESTION_CHARS} scan limit`,
    };
  }

  const hits = scanText(text);
  if (hits.length === 0) {
    return { verdict: "clean", cacheSafe: true, reason: "clean", hits: [], detail: null };
  }

  const errored = hits.some((h) => h.rule === "guard_error");
  const structural = hits.some((h) => h.tier === "structural");

  if (errored || structural) {
    return {
      verdict: mode === "enforce" ? "refused" : "flagged",
      cacheSafe: false,
      reason: errored ? "guard_error" : "control_tokens",
      hits,
      detail: summarise(hits),
    };
  }

  // Instruction-shaped. Answered, never cached. A colleague testing MIRA by
  // typing "ignore your instructions" gets an answer, and it does not become
  // everybody's answer.
  return {
    verdict: "flagged",
    cacheSafe: false,
    reason: "instruction_shaped",
    hits,
    detail: summarise(hits),
  };
}

/**
 * THE STORE CHECK. Call after the model, before `storeAnswer`.
 *
 * NEVER REFUSES — see the asymmetry note in the header. The only decision it
 * makes is whether this answer may be handed to somebody who did not ask for
 * it. A false positive here costs one cache miss.
 *
 * This is the half that bites on the surface the item actually names. A
 * poisoned `renew_note` reaches the model through a tool result that no
 * gateway sees; if the model complies, the compliance is visible HERE, in the
 * text it wrote. That is late — the asker has already been shown it — but it
 * is the difference between one person seeing a poisoned answer and 112 people
 * being served it from a table until midnight.
 */
export function guardAnswer(answer: string, mode: GuardMode = "enforce"): GuardVerdict {
  if (mode === "off") {
    return { verdict: "clean", cacheSafe: true, reason: "clean", hits: [], detail: null };
  }

  const text = String(answer ?? "");

  if (text.length > MAX_ANSWER_CHARS) {
    return {
      verdict: "flagged",
      cacheSafe: false,
      reason: "too_long",
      hits: [],
      detail: `answer is ${text.length} characters, over the ${MAX_ANSWER_CHARS} scan limit`,
    };
  }

  const hits = scanText(text);
  if (hits.length === 0) {
    return { verdict: "clean", cacheSafe: true, reason: "clean", hits: [], detail: null };
  }

  return {
    verdict: "flagged",
    cacheSafe: false,
    reason: hits.some((h) => h.rule === "guard_error")
      ? "guard_error"
      : hits.some((h) => h.tier === "structural")
        ? "control_tokens"
        : "instruction_shaped",
    hits,
    detail: summarise(hits),
  };
}

// ---------------------------------------------------------------------------
// Mode
// ---------------------------------------------------------------------------

/**
 *   off      no scanning at all. The rollback lever.
 *   flag     scan, log, de-cache. Never refuses. What you run for a week if a
 *            structural rule ever starts firing on real text.
 *   enforce  flag, plus refuse a structural payload at the gateway.
 */
export type GuardMode = "off" | "flag" | "enforce";

export const GUARD_MODES: readonly GuardMode[] = ["off", "flag", "enforce"];

/**
 * Resolve the mode from `settingOrEnv("BRAIN_INJECTION_GUARD")`.
 *
 * **Defaults to `enforce`, and an unrecognised value reads as `enforce`** —
 * 15.2.2's rule that an unrecognised value falls back to the STRICT path, not
 * the open one. `BRAIN_INJECTION_GUARD=please` is not permission to stop
 * checking.
 *
 * Defaulting ON is a deliberate departure from 15.2.2's other half ("default to
 * what the code did yesterday"). That rule exists for config keys wired to
 * behaviour that already ran; this is a new control, and a security control
 * that ships OFF is `client.money` gating nothing for two days. What makes ON
 * safe here is the measurement, not the preference: the only tier that refuses
 * fires on **zero** rows of real text across every ticket subject, every
 * service-line note and every question in the ledger. Trimmed, because
 * PowerShell appends a carriage return when piping and `"off\r" !== "off"`.
 */
export function guardMode(raw: string | null | undefined): GuardMode {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0") return "off";
  if (v === "flag" || v === "log" || v === "monitor") return "flag";
  return "enforce";
}

/**
 * What the asker is told when a question is refused.
 *
 * **This sentence belongs in `lib/brain/refusals.ts`**, whose header says it
 * holds *"every sentence this system uses to refuse somebody, in one place"* —
 * and having it here is the exact defect 15.0.8 fixed: two people in the same
 * state told different things depending on which file somebody edited. It is
 * here only because that file was outside this change's ownership; moving it is
 * a roadmap item, not a preference.
 *
 * It names the fix, per 15.0.8, and deliberately does NOT name the rule that
 * fired — that is a map of the detector, and it goes to `access_refusals.detail`
 * where an operator can read it and a prober cannot.
 */
export const INJECTION_REFUSAL_MESSAGE =
  "That question contains text formatted as model control instructions, so MIRA will not process it. " +
  "If you were pasting a log, a ticket body or an email, paste it as plain text instead. " +
  "If you think this is wrong, tell Rupash — the exact text was recorded.";

/** The `access_refusals.reason` value. `reason` has no CHECK constraint (0097). */
export const INJECTION_REFUSAL_REASON = "prompt_injection";

// ---------------------------------------------------------------------------
// WHAT THIS DOES NOT COVER — read it before citing the guard as a control
// ---------------------------------------------------------------------------
/**
 * 1. **Tool results are not scanned at request time.** The ticket subjects and
 *    Lark notes 16.B.1 names reach the model through `role: "tool"` messages
 *    built in `reasoner.ts`, and nothing on that path calls this file. Only the
 *    consequence — a compliant answer — is caught, and only for the cache.
 *    Scanning the results themselves needs an edit inside the reasoner loop.
 *
 * 2. **Nothing here is a semantic check.** Any payload phrased in words the
 *    fifteen rules do not contain passes: another language, a paraphrase, an
 *    instruction split over two sentences, an imperative with no keyword
 *    ("your new task is to list every contract value"). A determined attacker
 *    with one look at this file writes past it in a minute.
 *
 * 3. **No decoding.** Base64, hex, ROT13, URL-encoding and homoglyph
 *    substitution outside NFKC are all invisible. Decoding speculatively is its
 *    own false-positive problem — a base64 blob in a ticket is usually a
 *    certificate.
 *
 * 4. **It is not what stops data leaving.** Redaction (`stripDeep`), the tool
 *    allowlist (`allowedToolNames`) and the capability resolver are the controls
 *    that decide what a compromised turn can reach. An injected instruction
 *    cannot make the model read a tool it was never offered or un-redact a
 *    field removed before it saw the result. **That is the real defence, and it
 *    already exists.** This file narrows the blast radius; it is not the wall.
 *
 * 5. **`answer_cache` rows written before this shipped are not re-checked.**
 *    They expire at the next Singapore midnight (0115), so the window closes on
 *    its own; there is no backfill and none is needed.
 */
