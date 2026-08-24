/**
 * WHAT COUNTS AS A LEARNING SIGNAL — ROADMAP 16.E.1, migration 0119.
 *
 * One implementation, three callers: `scripts/signal-sweep.mjs` writes with it,
 * `evals/signal-detect.mjs` tests it, `app/admin/signals/page.tsx` reads with
 * it. Two definitions of "what counts as the same question" is the failure this
 * repo keeps re-learning — `readFixtureDates()`, `v_service_expiry`, the merge
 * detector — so the rules live here and nowhere else.
 *
 * RAW-NODE LOADABLE, and `scripts/check-eval-imports.mjs` enforces it: no path
 * aliases, no extension-less local imports, no enums, no parameter properties.
 * It is also deliberately PURE — no Supabase client, no env, no I/O. Every
 * function takes plain rows and returns plain objects, which is what lets the
 * eval seed a failure without a database.
 *
 * ── THE THREE FIGURES THE ROADMAP ITEM QUOTES, RE-MEASURED 2026-08-24 ────────
 *
 * The item says *"0 of 472 conversations have ever been rated … 14 re-asks and
 * 8 dead ends already sit in the data unused"*. Measured against the live v2
 * database by `scripts/signal-measure.mjs`:
 *
 *   472 conversations  ->  751.   Stale, as expected; it grows daily.
 *   0 ever rated       ->  0 of 751. HELD. `rating` is null on every row, and
 *                          so is `triaged_at`. Explicit feedback is still not
 *                          a mechanism that exists here.
 *   8 dead ends        ->  44 zero-row tool calls over 38 conversations, of
 *                          which **7 are genuine search failures**. The rest
 *                          are correct: 35 named something that is not in the
 *                          corpus, and 2 were not lookups at all.
 *   14 re-asks         ->  **not reproducible, and the naive count is noise.**
 *                          Same asker, same normalised question, inside 15
 *                          minutes: **6**, of which one is `gate test` and the
 *                          other five are one eval question repeating. **None
 *                          of the six had a failing first answer**, and
 *                          **neither of the two genuine re-asks in the data
 *                          shares a normalised key with what it repeats**. So
 *                          exact-key matching scores 0 for 2 on the real ones
 *                          and 6 for 6 on fixture traffic.
 *
 * ── RE-ASK ──────────────────────────────────────────────────────────────────
 *
 * **A re-ask is only a signal if the FIRST answer was inadequate.** That gate,
 * not the similarity threshold and not N, is what separates signal from noise,
 * and the measurement says so three ways:
 *
 *   - Same asker inside 30 minutes gives 34 pairs. Requiring inadequacy on the
 *     first answer leaves 3, of which similarity then removes 1.
 *   - The two real re-asks score 0.33 and 0.78. A NON-signal pair in the same
 *     data — `Contact person of pactrims.org` followed by `contact person of
 *     omoomo.com.sg`, 17 minutes apart — scores **0.40**. **Similarity alone
 *     ranks a false positive above a true one.** That is the item's own warning
 *     ("two different clients' expiry dates in a row is not a signal") sitting
 *     in the real rows, and only the gate excludes it.
 *   - N does not matter yet, and pretending it was tuned would be a lie. The
 *     detector returns the same 2 signals at **every N from 5 minutes to 24
 *     hours**; below 5 it drops to 1. Both real re-asks land inside 3 minutes.
 *     N is a conservative bound for when volume grows, not the discriminator.
 *
 * The similarity floor is not knife-edge but it is not free either: 0.0 gives
 * 3, anything from 0.1 to 0.33 gives 2, and **0.4 gives 1** — it would drop the
 * CareCorner re-ask, which is the clearest one in the data.
 *
 * With no ratings anywhere, inadequacy is evidenced two ways, both observable:
 *   - the answer's trace contains a zero-row lookup, or
 *   - the answer text says it could not find something.
 *
 * WHY NOT `normaliseQuestion()` ALONE. It is reused — as the tokeniser's base
 * and as the exact-key check — but it cannot be the whole rule. It folds 160
 * spellings into 155: a punctuation and case folder, not a similarity measure.
 * `Do you know the contact person of CareCorner ?` and `Websiet name is
 * https://www.carecorner.org.sg/` are the same person retrying the same need
 * two minutes apart and share no normalised key at all.
 *
 * WHY CONTAINMENT AND NOT JACCARD. A retry is usually SHORTER — a bare domain,
 * a corrected spelling. Jaccard punishes the length difference, which is the
 * one thing a retry reliably has.
 *
 * ── DEAD END ────────────────────────────────────────────────────────────────
 *
 * **Zero rows is usually CORRECT, and that is the finding.** Of 44 zero-row
 * calls, 35 named something genuinely absent and 2 were not lookups: the model
 * asked `expiring_maintenance{days_ahead:0}` for "how many WordPress
 * Maintenance expiring today?" and zero IS the answer. A table that recorded
 * every zero-row call would be ~80% noise, and 16.E.2 clusters what this table
 * holds.
 *
 * So a dead end is a zero-row call from a tool whose argument NAMES A THING —
 * `LOOKUP_TOOLS`. The corpus-gap / search-gap split that follows is computed by
 * the READER against today's corpus rather than stored, because a needle that
 * was unfindable in June is findable now (0057 fixed `CareCorner`) and a stored
 * verdict would be a wrong answer that arrives looking like a right one.
 *
 * ── DROPPED: ABANDONMENT ────────────────────────────────────────────────────
 *
 * Not observable, so not invented. Every one of the 751 conversations carries a
 * non-empty answer; there are 0 traces without a conversation row; the failed
 * and stuck `lark_events` rows are transport errors against synthetic message
 * ids from evals, which is the system failing rather than a person giving up.
 * **A person who got a perfect answer and a person who gave up in disgust
 * produce byte-identical records**: one row, no rating, nothing after it. It
 * becomes observable when a session exists to abandon — 16.E.17.
 *
 * ── DROPPED: MANUAL OVERRIDE ────────────────────────────────────────────────
 *
 * Nothing produces one. Three places would if anyone used them, all measured
 * 2026-08-24: `ai_conversations.triaged_at` 0 of 751 (the triage control on
 * /admin/platform/quality has never been pressed); `renewal_queue
 * .outcome_source = 'console'` 0 of 500 (79 lark_note, 421 unset); and no
 * `audit_logs` row in 1,000 touches `ai_conversations`, `ai_actions` or
 * `assistant_prompt_versions` — every `employee` actor row is console
 * administration. Two empty columns would describe an intention, which is
 * §13's whole complaint.
 */

/** The three signal types this table actually records. See the header for the two dropped. */
export const SIGNAL_TYPES = ["reask", "dead_end", "refusal"] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

/** How a row got here. Kept apart from `detected_at` so a backfill cannot pass for live capture. */
export const SIGNAL_ORIGINS = ["backfill", "sweep"] as const;

/**
 * N, and the honest account of why this number.
 *
 * **It changes nothing today.** Sensitivity swept 2m / 5m / 10m / 15m / 30m /
 * 60m / 2h / 24h: identical output — the same two signals — for every value
 * from 5 minutes upward. Any claim that 15 was tuned would be false.
 *
 * So it is chosen on the shape of the gaps rather than on the outcome. Measured
 * over the 38 consecutive human question gaps by one identified asker: p50
 * **16.9 min**, p75 146.9 min. Fifteen minutes sits just under the median, which
 * is the property that matters — sooner than this person usually asks their
 * NEXT question, therefore still working on the last one.
 *
 * Deliberately tight rather than generous, because the failure mode grows with
 * volume: at 751 conversations a loose N costs nothing, and at 10,000 it starts
 * pairing unrelated questions that happen to share a word.
 */
export const REASK_WINDOW_MINUTES = 15;

/**
 * Containment floor. The two real re-asks score 0.33 and 0.78.
 *
 * **This threshold does not separate signal from noise and must not be sold as
 * if it does** — the highest-scoring non-signal pair in the same data scores
 * 0.40, higher than one of the two true ones. It only rules out pairs with
 * nothing in common at all (`is Monwai smart ?` -> `who i can contact for
 * Domain Renewal ?`, 0.00). The inadequacy gate is the discriminator.
 *
 * Swept: 0.0 -> 3 signals, 0.1 to 0.33 -> 2, 0.4 -> 1, 0.8 -> 0. So 0.3 has
 * room below it and a cliff immediately above it.
 */
export const REASK_MIN_SIMILARITY = 0.3;

/**
 * Tools whose argument NAMES A THING, so zero rows means "we could not find
 * what you asked for".
 *
 * `expiring_maintenance` and `expiring_services` are excluded on purpose: they
 * take a window, not a name, and zero rows is the correct answer to "what
 * expires today". Both appear in the live zero-row set, and both are answers.
 */
export const LOOKUP_TOOLS = ["search_clients", "find_client", "website_360", "knowledge_search"];

/**
 * Refusal reasons that are a signal, and the ones that are not.
 *
 * Only refusals about WHO SOMEBODY IS. `privileged_parameter` is the gate
 * working correctly on a person who is allowed in and asked for something they
 * may not have; `rate_limited` and `spend_capped` are throttles;
 * `channel_unknown` is a configuration error and is not about a person at all.
 * **Recording correct behaviour as a learning signal is the same mistake as
 * recording a correct empty result as a dead end** — one rule, applied twice.
 *
 * `lark_events` transport rejections are also excluded, and that one is a
 * closer call: 10 of the 12 are eval fixtures with synthetic chat ids, and the
 * remaining 2 are the DM allowlist doing exactly what policy says. They stay on
 * /admin/activity/refusals via `v_refusals`, which is where a refusal belongs.
 */
export const REFUSAL_SIGNAL_REASONS = ["unknown_person", "suspended"];

/**
 * Fold a question to its comparison key — REUSED, not re-implemented, and not
 * copied a third time.
 *
 * `normaliseQuestion()` lives in `scripts/corpus-measure.mjs`. That file cannot
 * be imported by anything the Next server bundles: it reads `.env.local` off
 * `import.meta.url`, constructs a Supabase client at module scope and ends in a
 * guarded top-level `await main()`. `lib/brain/answer-cache-key.ts` already hit
 * exactly this and resolved it once, with the argument written out in its
 * header: one verbatim copy on the request-path side, held byte-equal to the
 * original by `evals/cache-capability-split.mjs` over every distinct question
 * in the live ledger.
 *
 * So this module takes THAT copy. A second request-path copy would make three
 * spellings of one concept and would not be covered by the assertion that keeps
 * the pair honest.
 */
export { normaliseQuestion } from "./answer-cache-key.ts";
import { normaliseQuestion as fold } from "./answer-cache-key.ts";

/**
 * Words that carry no topic. Deliberately short: an aggressive stop list starts
 * deciding which questions are about the same thing, which is the tokeniser
 * making the judgement the similarity score is supposed to make.
 */
const STOP = new Set(
  ("the a an is are was were do does did what when where who whom which how why can could would should " +
    "will shall may i you we they he she it me my our their his her its of for for to in on at by with " +
    "from and or not no yes please tell about know there any").split(" ")
);

/**
 * Content tokens. A domain contributes BOTH its whole form and its labels, so
 * `carecorner.org.sg` matches `CareCorner` — which is the exact shape of the
 * one genuine re-ask in the data, and the shape 0057 already had to fix inside
 * `search_clients` for the same reason.
 */
export function contentTokens(q: string): Set<string> {
  const s = fold(q).replace(/https?:\/\/|www\./g, " ");
  const out = new Set<string>();
  for (const raw of s.split(/[^a-z0-9.]+/)) {
    const w = raw.replace(/^\.+|\.+$/g, "");
    if (!w) continue;
    if (w.length > 2 && !STOP.has(w)) out.add(w);
    if (w.includes(".")) for (const part of w.split(".")) if (part.length > 2 && !STOP.has(part)) out.add(part);
  }
  return out;
}

/** Containment: shared tokens over the SHORTER question. See the header for why not Jaccard. */
export function similarity(a: string, b: string): number {
  const A = contentTokens(a);
  const B = contentTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size);
}

/**
 * The answer said it could not find something.
 *
 * Matched against the ANSWER, never the question — "the hosting record is
 * wrong" is a question and "I couldn't find that record" is a failure, and the
 * feedback detector (0051) already learned that lesson the expensive way.
 */
const NOT_FOUND =
  /(no (?:records?|results?|matching|information|data|client|entry|entries)|couldn'?t find|could not find|cannot find|can'?t find|unable to find|unable to locate|nothing (?:on file|found)|don'?t have (?:any|that|the)|do not have (?:any|that|the)|no (?:such )?client|not found)/i;

export function answerSaysNotFound(answer: string | null | undefined): boolean {
  return NOT_FOUND.test(String(answer ?? ""));
}

/**
 * The name a lookup was given, or null when the call carried no name.
 *
 * Null is the load-bearing return: it is what excludes
 * `expiring_maintenance{days_ahead:0}` from being a dead end.
 */
export function needleOf(toolName: string, args: unknown): string | null {
  if (!LOOKUP_TOOLS.includes(toolName)) return null;
  const a = (args ?? {}) as Record<string, unknown>;
  for (const k of ["query", "domain", "name", "q"]) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** A needle reduced to something comparable against a stored domain. */
export function bareDomain(needle: string): string {
  return needle
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/)[0]
    .replace(/\.+$/, "");
}

// ---------------------------------------------------------------------------
// The row shapes the detector consumes. Structural on purpose: the sweep passes
// PostgREST rows, the eval passes literals, and neither should need a class.
// ---------------------------------------------------------------------------

export interface ConversationRow {
  id: string;
  question: string;
  answer?: string | null;
  source?: string | null;
  channel_key?: string | null;
  channel?: string | null;
  requested_by_employee_id?: string | null;
  created_at: string;
}

export interface ToolCallRow {
  id: string;
  conversation_id: string;
  tool_name: string;
  ok: boolean;
  result_rows?: number | null;
  arguments?: unknown;
  created_at: string;
}

export interface RefusalRow {
  id: string;
  reason: string;
  created_at: string;
  channel?: string | null;
  employee_id?: string | null;
  identity_hint?: string | null;
}

/** What the sweep inserts. `dedupe_key` is what makes a re-run idempotent. */
export interface DetectedSignal {
  signal_type: SignalType;
  dedupe_key: string;
  occurred_at: string;
  conversation_id: string | null;
  source_table: string | null;
  source_ref: string | null;
  asked_by_employee_id: string | null;
  asker_hint: string | null;
  asked_by_source: string | null;
  channel_key: string | null;
  detail: Record<string, unknown>;
}

/**
 * Who asked, as one comparable string.
 *
 * `requested_by_employee_id` is the real answer and is present on 34 of 64
 * human rows. `askerHint` is the caller's recovered fallback — the Lark
 * `sender_id`, matched from `lark_events` — and it is recorded on the row
 * rather than folded in silently, because it is an INFERENCE and a reader is
 * entitled to know which rows rest on one.
 *
 * **Returns null when neither is known, and a null asker can never re-ask.**
 * That rule was written after breaking it. The first measurement bucketed every
 * unidentified conversation under `anon:<channel>` and reported **16** naive
 * re-asks, 15 of them `ping` — eleven pings from a shared bucket that are
 * actually several colleagues smoke-testing, read as one person retrying. With
 * identity resolved per sender the same rule finds **6**. Two anonymous rows
 * are not evidence of one person trying twice, and a pseudo-asker is the
 * cheapest way to manufacture a signal that was never there.
 */
export function askerKey(c: ConversationRow, askerHint?: string | null): string | null {
  if (c.requested_by_employee_id) return `emp:${c.requested_by_employee_id}`;
  if (askerHint) return `hint:${askerHint}`;
  return null;
}

/**
 * RE-ASKS. `askerHintOf` recovers an identity for rows the ask route never
 * resolved; return null from it and only `requested_by_employee_id` is used.
 */
export function detectReasks(
  conversations: ConversationRow[],
  toolCalls: ToolCallRow[],
  askerHintOf: (c: ConversationRow) => string | null = () => null,
  opts: { windowMinutes?: number; minSimilarity?: number } = {}
): DetectedSignal[] {
  const windowMinutes = opts.windowMinutes ?? REASK_WINDOW_MINUTES;
  const minSimilarity = opts.minSimilarity ?? REASK_MIN_SIMILARITY;

  const deadEndConversations = new Set<string>();
  for (const t of toolCalls) {
    if (t.ok && t.result_rows === 0 && needleOf(t.tool_name, t.arguments)) deadEndConversations.add(t.conversation_id);
  }

  const byAsker = new Map<string, Array<ConversationRow & { _hint: string | null }>>();
  for (const c of conversations) {
    const hint = askerHintOf(c);
    const key = askerKey(c, hint);
    if (!key) continue;
    const list = byAsker.get(key) ?? [];
    list.push({ ...c, _hint: hint });
    byAsker.set(key, list);
  }

  const out: DetectedSignal[] = [];
  for (const [, list] of byAsker) {
    list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    for (let i = 1; i < list.length; i++) {
      const first = list[i - 1];
      const again = list[i];
      const gapMinutes = (Date.parse(again.created_at) - Date.parse(first.created_at)) / 60000;
      if (!(gapMinutes >= 0 && gapMinutes <= windowMinutes)) continue;

      // THE GATE. Everything above this line is "somebody asked twice"; this is
      // what makes it a signal rather than a person with two questions.
      const byTrace = deadEndConversations.has(first.id);
      const byText = answerSaysNotFound(first.answer);
      if (!byTrace && !byText) continue;

      const score = similarity(first.question, again.question);
      if (score < minSimilarity) continue;

      out.push({
        signal_type: "reask",
        // The REPEAT identifies the signal: one row per retry, so a person who
        // tries three times leaves two.
        dedupe_key: `reask:${again.id}`,
        occurred_at: again.created_at,
        conversation_id: again.id,
        source_table: null,
        source_ref: null,
        asked_by_employee_id: again.requested_by_employee_id ?? null,
        asker_hint: again.requested_by_employee_id ? null : again._hint,
        asked_by_source: again.source ?? null,
        channel_key: again.channel_key ?? again.channel ?? null,
        detail: {
          first_conversation_id: first.id,
          gap_minutes: Math.round(gapMinutes * 10) / 10,
          similarity: Math.round(score * 100) / 100,
          // WHICH evidence, not just that there was some. A re-ask after a
          // zero-row search is a search problem; a re-ask after a hedged answer
          // with a full trace is a reasoning problem, and 16.E.2 needs to tell
          // them apart.
          evidence: byTrace && byText ? "dead_end+not_found_text" : byTrace ? "dead_end" : "not_found_text",
          exact_key_match: fold(first.question) === fold(again.question),
        },
      });
    }
  }
  return out;
}

/**
 * DEAD ENDS. One row per zero-row LOOKUP call — the observation is the call,
 * not the conversation, so five searches for one client leave five rows and the
 * reader can see it was five.
 */
export function detectDeadEnds(toolCalls: ToolCallRow[], conversations: ConversationRow[]): DetectedSignal[] {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const out: DetectedSignal[] = [];
  for (const t of toolCalls) {
    if (!t.ok || t.result_rows !== 0) continue;
    const needle = needleOf(t.tool_name, t.arguments);
    if (!needle) continue;
    const c = byId.get(t.conversation_id);
    out.push({
      signal_type: "dead_end",
      dedupe_key: `dead_end:${t.id}`,
      occurred_at: t.created_at,
      conversation_id: t.conversation_id,
      source_table: "tool_calls",
      source_ref: t.id,
      asked_by_employee_id: c?.requested_by_employee_id ?? null,
      asker_hint: null,
      // Null when the answer died before its conversation row was written —
      // 0049 keeps those traces on purpose, and they are the most interesting.
      asked_by_source: c?.source ?? null,
      channel_key: c?.channel_key ?? c?.channel ?? null,
      detail: { tool: t.tool_name, needle, orphan_trace: !c },
    });
  }
  return out;
}

/**
 * REFUSALS. A POINTER, never a copy.
 *
 * `access_refusals` (0097) already holds the channel, the reason, the identity
 * and the question, and it is read by /admin/activity/refusals. Copying those
 * fields here would put the same fact in two tables that can disagree — the
 * failure this repo keeps finding — so the signal row carries the pointer and
 * the reader joins.
 */
export function detectRefusals(refusals: RefusalRow[]): DetectedSignal[] {
  const out: DetectedSignal[] = [];
  for (const r of refusals) {
    if (!REFUSAL_SIGNAL_REASONS.includes(r.reason)) continue;
    out.push({
      signal_type: "refusal",
      dedupe_key: `refusal:${r.id}`,
      occurred_at: r.created_at,
      conversation_id: null,
      source_table: "access_refusals",
      source_ref: r.id,
      asked_by_employee_id: r.employee_id ?? null,
      asker_hint: r.identity_hint ?? null,
      // access_refusals carries no `source` column, so this is null for a
      // reason rather than by omission: a refused request never became a
      // conversation and nothing recorded whether an eval made it.
      asked_by_source: null,
      channel_key: r.channel ?? null,
      detail: { reason: r.reason },
    });
  }
  return out;
}

/** All three, in one call. The sweep and the eval both use this. */
export function detectAll(input: {
  conversations: ConversationRow[];
  toolCalls: ToolCallRow[];
  refusals: RefusalRow[];
  askerHintOf?: (c: ConversationRow) => string | null;
}): DetectedSignal[] {
  return [
    ...detectReasks(input.conversations, input.toolCalls, input.askerHintOf),
    ...detectDeadEnds(input.toolCalls, input.conversations),
    ...detectRefusals(input.refusals),
  ];
}
