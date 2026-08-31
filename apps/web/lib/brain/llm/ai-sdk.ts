import {
  APICallError,
  generateText,
  isStepCount,
  jsonSchema,
  streamText,
  tool,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from "ai";
import { settingOrEnv } from "../../settings.ts";
import {
  LlmError,
  type LlmChatOptions,
  type LlmMessage,
  type LlmProvider,
  type LlmResponse,
  type LlmToolCall,
} from "./types.ts";
import { coolDown, coolDownProvider, pickModel, type Tier } from "./registry.ts";

/**
 * ── 16.A.3 PHASE 2 — ONE ADAPTER BODY, ON THE VERCEL AI SDK ─────────────────
 *
 * `moonshot.ts` and `openrouter.ts` were two hand-written OpenAI-compatible
 * clients: two `toWireMessages`, two `parseToolCalls`, two retry loops, two
 * deadline implementations — and, because a streamed body parser is 120 lines
 * of subtle invariants, only ONE of them could stream. This file is the single
 * body both of them now configure, and the SDK owns the wire.
 *
 * WHAT THE SDK IS AND IS NOT ALLOWED TO DO HERE, because that boundary is the
 * whole safety argument of this change:
 *
 *   IT OWNS      the HTTP request, the SSE decode, tool-call fragment
 *                reassembly, usage parsing, and error classification.
 *
 *   IT DOES NOT  run the tool loop. Every tool below is declared WITHOUT an
 *                `execute` function, so `generateText`/`streamText` stop at the
 *                tool call and hand it back. Give a v7 tool an `execute` and the
 *                SDK calls it, feeds the result back and loops — which would put
 *                tool execution inside the SDK, and tool execution is exactly
 *                where `redactMoney`/`stripDeep` (0046) run and where the
 *                capability filter refuses an out-of-scope call. `stopWhen:
 *                isStepCount(1)` is belt and braces on top of that: with no
 *                executable tool there is nothing to loop over, and the cap says
 *                so out loud.
 *
 *   IT DOES NOT  decide which model answers, or what happens when one is busy.
 *                `pickModel`/`coolDown` still do, and `maxRetries: 0` is passed
 *                on every call so the SDK's own retry layer cannot re-dial a
 *                model this code has just put on cooldown. The failover chain
 *                16.D.1 proved live (Moonshot direct → the same models via
 *                OpenRouter → a different vendor) is untouched.
 *
 * ── THREE THINGS THE SDK GETS WRONG FOR US, ALL FOUND BY PROBING RATHER THAN
 *    BY READING DOCUMENTATION ───────────────────────────────────────────────
 *
 *   ① MOONSHOT'S `cached_tokens` IS DROPPED. `@ai-sdk/openai-compatible` reads
 *      cached input tokens from `usage.prompt_tokens_details.cached_tokens` —
 *      the OpenAI/OpenRouter spelling — and Moonshot reports them at the TOP
 *      LEVEL as `usage.cached_tokens`. Fed a body carrying `cached_tokens: 60`
 *      the SDK reported `cacheReadTokens: 0` and `noCacheTokens: 100`.
 *
 *      That is the 0048 defect returning: cached input bills at a tenth of the
 *      normal rate, so every cost figure would be overstated again, and
 *      CLAUDE.md's whole prefix-caching measurement (3,328 of 3,446, 96.6%)
 *      would read as zero forever while looking like a finding. `rawUsage()`
 *      below reads the vendor's own object and prefers it.
 *
 *   ② A STREAM THAT DIES DOES NOT THROW. It emits an `error` PART and resolves
 *      `finishReason` to `"error"`, so a consumer that only reads the text gets
 *      a truncated answer that looks complete — the exact failure the old
 *      `readStreamedBody` refused to commit. Turned back into a thrown
 *      `LlmError` in `runStreaming`.
 *
 *   ③ A STREAMED TOOL-CALL NAME IS TAKEN FROM THE FIRST FRAGMENT ONLY.
 *      `StreamingToolCallTracker.processExistingToolCall` appends `arguments`
 *      and ignores `function.name`, where the old parser appended both. See
 *      `parseToolCalls` for why this is recorded rather than worked around.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Exponential backoff with jitter: ~1s, ~2s, capped at 5s. Unchanged from the
 * two adapters this replaces, and the jitter is still the part that matters —
 * the reasoner makes several tool rounds per question, so without it every
 * round of every concurrent question retries on the same beat and arrives at an
 * already-overloaded provider together.
 */
const backoffMs = (attempt: number) =>
  Math.min(1000 * 2 ** (attempt - 1), 5000) + Math.floor(Math.random() * 400);

const MAX_ATTEMPTS = 3;

/**
 * 15.4.3, carried over verbatim. Two limits, and both are needed:
 *
 *   PER_CALL_MS  no single attempt may eat the whole budget, or the first hung
 *                call leaves nothing for the retry that would have succeeded.
 *   deadlineAt   the caller's ABSOLUTE instant. Retries are inside it, not on
 *                top of it — "three attempts of thirty seconds" is ninety
 *                seconds of a budget nobody agreed to.
 */
/**
 * OVERRIDABLE FOR TESTS ONLY, and 16.F.37 is why it had to become so.
 *
 * The cool-down-on-hang branch below only fires when an attempt got its FULL
 * allowance — the distinction that separates "this model is stalling" from
 * "our own deadline ran out". Proving that at runtime against a hung socket
 * would otherwise cost 45 seconds per attempt in every gate run, and the
 * alternative — asserting the branch exists by reading the source — is
 * precisely what let the Lark thread fix ship into a branch that never ran.
 *
 * So the eval sets this to a second and exercises the real code path. The
 * precedent is `MOONSHOT_BASE_URL`, which `evals/openrouter.mjs` and
 * `evals/provider-deadline.mjs` already repoint at a local fake for the same
 * reason: a test that cannot reach the behaviour tests the test.
 *
 * Unset in every real environment, where it stays 45s.
 */
const PER_CALL_MS = (() => {
  const override = Number(process.env.BRAIN_PER_CALL_MS);
  return Number.isFinite(override) && override > 0 ? override : 45_000;
})();

export interface AiSdkAdapterConfig {
  /** `LlmProvider.name`, and the `provider_key` this adapter may pick models for. */
  name: string;
  /**
   * The built-in tier map — THE FLOOR, used only when `models` is empty or
   * unreachable. Normal operation reads the registry and never touches it.
   */
  tierModels: Record<Tier, string>;
  /** Turns a model id into an SDK language model. One per vendor. */
  languageModel: (modelId: string) => LanguageModel;
  /** Extra request headers, e.g. OpenRouter's spend attribution. */
  headers?: Record<string, string>;
  /**
   * 6.16.7 — what to send to make this vendor answer a SIMPLE question without
   * paying for deliberation, as a `providerOptions` fragment. Applied ONLY on
   * the `cheap` tier (the classifier's `simple`) and only when
   * `BRAIN_THINKING_AUTO=on`.
   *
   * PER-VENDOR BECAUSE THE ANSWER IS PER-VENDOR, not to be tidy. Moonshot
   * turns thinking off outright — a measured 47% latency win at identical
   * correctness. Anthropic must NOT: disabling thinking on Opus 5 makes the
   * model occasionally write a tool call into its visible text instead of a
   * `tool_use` block, which succeeds, never runs, and raises nothing. It
   * lowers `effort` instead.
   *
   * A FUNCTION OF THE RESOLVED MODEL, not a static object — because whether
   * the lever is even ACCEPTED depends on the model, and getting that wrong
   * is a 400 on every request rather than a missed optimisation.
   *
   * Measured against the live Anthropic API on 2026-08-31, and this is the
   * whole reason the signature changed:
   *
   *   claude-haiku-4-5   400 "This model does not support the effort parameter"
   *   claude-sonnet-5    accepted — 4,000 output tokens -> 1,688
   *   claude-opus-5      accepted — 962 -> 619
   *
   * **haiku is the CHEAP tier**, which is the only tier this fragment applies
   * to — so a static object would have sent `effort` to the one model that
   * refuses it and broken every simple question. It also does not need the
   * lever: haiku returns no thinking blocks at all and rejects adaptive
   * thinking, so there is nothing there to turn off (CP8 — a knob that
   * disables something already off).
   *
   * Return `null` for a model that must not receive the fragment. An adapter
   * with no safe lever at all omits the field entirely, and the feature is
   * then inert for it rather than quietly harmful.
   */
  tierProviderOptions?: (
    tier: Tier,
    modelId: string,
    ctx: { fastTierEnabled: boolean }
  ) => Record<string, unknown> | null;

  /**
   * 16.F.34 — what to send so this vendor CACHES the reusable prefix, as a
   * `providerOptions` fragment attached to the system block.
   *
   * OMITTED BY VENDORS THAT CACHE ON THEIR OWN. Moonshot does prefix caching
   * automatically and needs nothing here; Anthropic caches only where a
   * request carries an explicit `cache_control` breakpoint, so without this
   * every Claude question re-pays for the same ~3,400-token prefix.
   *
   * A FUNCTION OF THE MODEL for the same reason `fastTierProviderOptions` is:
   * measured 2026-08-31, `claude-haiku-4-5` would NOT cache a prefix that
   * size while sonnet and opus both did, so whether the marker is worth
   * sending is a property of the model and not of the vendor.
   *
   * Unlike the fast-tier fragment this applies on EVERY tier, because a
   * reusable prefix is reusable regardless of how hard the question is.
   */
  promptCacheProviderOptions?: (modelId: string) => Record<string, unknown> | null;
}

/* ── messages ─────────────────────────────────────────────────────────────── */

/**
 * `LlmMessage[]` → the SDK's prompt.
 *
 * TWO CONVERSIONS, AND BOTH ARE FORCED BY v7 RATHER THAN CHOSEN.
 *
 * THE SYSTEM PROMPT MOVES OUT OF THE ARRAY. `Prompt.allowSystemInMessages`
 * defaults to FALSE in v7, so a `role: "system"` entry inside `messages` is an
 * `AI_InvalidPromptError` thrown client-side before a socket opens. The wire
 * result is identical either way — probed against a recording server, a leading
 * `instructions` string serialises as `{"role":"system", …}` at the front of
 * `messages`, byte for byte what `toWireMessages` used to send — so this is a
 * change of call shape and not of what the model receives.
 *
 * ONLY THE LEADING RUN IS LIFTED. Both callers in this codebase (the reasoner
 * and the complexity classifier) put exactly one system message first, so the
 * common path is exact. A system message appearing AFTER a user or assistant
 * turn cannot be expressed as `instructions` without moving it, and moving it
 * would silently change the prompt — so that case keeps every message in place
 * and switches `allowSystemInMessages` on instead. Position is preserved in
 * both branches; nothing is ever reordered.
 *
 * TOOL RESULTS BECOME TYPED PARTS. `LlmMessage` carries `toolCallId` and no tool
 * NAME, because the OpenAI wire format does not need one. `ToolResultPart` does.
 * It is recovered from the assistant turn that requested the call rather than
 * added to `LlmMessage`: the id → name mapping is already unambiguously present
 * in the conversation, and widening a shared interface to restate something it
 * already contains is how two fields start disagreeing.
 */
export function toPrompt(messages: LlmMessage[]): {
  instructions?: string;
  messages: ModelMessage[];
  allowSystemInMessages: boolean;
} {
  let lead = 0;
  while (lead < messages.length && messages[lead].role === "system") lead++;
  const trailingSystem = messages.slice(lead).some((m) => m.role === "system");

  const lifted = trailingSystem ? 0 : lead;
  const instructions = lifted
    ? messages
        .slice(0, lifted)
        .map((m) => m.content)
        .join("\n\n")
    : undefined;

  /** tool_call_id → tool name, learned from the assistant turns as we pass them. */
  const nameByCallId = new Map<string, string>();
  const out: ModelMessage[] = [];

  for (const m of messages.slice(lifted)) {
    if (m.role === "system") {
      out.push({ role: "system", content: m.content });
      continue;
    }
    if (m.role === "tool") {
      out.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: m.toolCallId ?? "",
            // Empty rather than invented when the id is unknown. A wrong name
            // would be a claim; an empty one is visibly missing.
            toolName: nameByCallId.get(m.toolCallId ?? "") ?? "",
            // `text`, not `json`. The reasoner hands us a JSON STRING it has
            // already built (and, since 16.B.19, possibly fenced by
            // `fenceToolResult`), and re-parsing it to hand back as `json`
            // would let a reformat change the bytes the model sees.
            output: { type: "text", value: m.content },
          },
        ],
      });
      continue;
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      for (const tc of m.toolCalls) nameByCallId.set(tc.id, tc.name);
      out.push({
        role: "assistant",
        content: [
          ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
          ...m.toolCalls.map((tc) => ({
            type: "tool-call" as const,
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.arguments,
          })),
        ],
      });
      continue;
    }
    if (m.role === "assistant") {
      out.push({ role: "assistant", content: m.content });
      continue;
    }
    out.push({ role: "user", content: m.content });
  }

  return { instructions, messages: out, allowSystemInMessages: trailingSystem };
}

/* ── tools ────────────────────────────────────────────────────────────────── */

/**
 * `LlmToolDef[]` → a v7 `ToolSet`, WITHOUT `execute`. See this file's header:
 * that absence is what keeps the tool loop — and therefore redaction and the
 * capability filter — in `reasoner.ts` where every eval since 0046 asserts it
 * lives.
 *
 * `jsonSchema()` takes the schema this codebase already writes by hand, so the
 * nine tools in `lib/brain/tools.ts` need no Zod rewrite and their serialised
 * form is unchanged — which matters beyond tidiness, because 16.A.8 measured
 * that the tool array leads the cached prefix.
 */
function toToolSet(defs: LlmChatOptions["tools"]): ToolSet | undefined {
  if (!defs?.length) return undefined;
  return Object.fromEntries(
    defs.map((t) => [
      t.name,
      tool({ description: t.description, inputSchema: jsonSchema(t.parameters) }),
    ])
  );
}

/** One tool call as the SDK reports it, narrowed to the fields we read. */
interface SdkToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  invalid?: boolean;
}

/**
 * The SDK's tool calls → `LlmToolCall[]`.
 *
 * MALFORMED JSON KEEPS ITS OLD SHAPE. A model can emit arguments that do not
 * parse; the SDK marks the call `invalid` and hands `input` back as the RAW
 * STRING. That is turned into `{ __unparsed: <string> }`, character for
 * character what the old `parseToolCalls` produced, so the reasoner still
 * returns a tool_result the model can recover from instead of the turn dying.
 *
 * AN UNKNOWN TOOL NAME IS PASSED THROUGH, NOT THROWN. The SDK flags it
 * `invalid` with a `NoSuchToolError` and does not raise — so the name reaches
 * `reasoner.ts`'s out-of-scope guard exactly as it did before, and the model is
 * told it may not use that tool rather than the question failing.
 *
 * ── THE ONE BEHAVIOUR THIS LOSES, STATED RATHER THAN HIDDEN ────────────────
 *
 * On a STREAMED round the old parser appended tool-call name fragments
 * (`slot.name += tc.function.name`) as well as argument fragments, because the
 * protocol permits a split at any byte. `StreamingToolCallTracker` requires
 * `function.name` on the first fragment and appends only `arguments`
 * afterwards, so a split name would be truncated to its first fragment and
 * arrive here as an unknown tool.
 *
 * Not worked around, for two reasons. It is unreachable through the SDK — the
 * tracker throws `InvalidResponseDataError` if the first fragment carries no
 * `id` or no `name`, so there is no state in which a partial name is silently
 * accepted and later completed. And "reassemble a name the SDK already
 * finalised" would mean a second tool-call parser living beside the one the SDK
 * owns, which is the two-implementations shape this swap exists to remove.
 * Verified against real streamed Moonshot tool rounds rather than assumed: see
 * the 16.A.3 roadmap entry.
 */
function parseToolCalls(calls: readonly SdkToolCall[] | undefined): LlmToolCall[] {
  if (!calls?.length) return [];
  return calls.map((tc) => ({
    id: tc.toolCallId,
    name: tc.toolName,
    arguments:
      typeof tc.input === "string"
        ? { __unparsed: tc.input }
        : tc.input && typeof tc.input === "object"
          ? (tc.input as Record<string, unknown>)
          : {},
  }));
}

/* ── usage ────────────────────────────────────────────────────────────────── */

/** The vendor's own `usage` object, which the SDK keeps on the STEP. */
function rawUsage(step: { usage?: LanguageModelUsage } | undefined): Record<string, unknown> {
  const raw = (step?.usage as { raw?: unknown } | undefined)?.raw;
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/**
 * Cached input tokens, read from the VENDOR's object first — see this file's
 * header, defect ①.
 *
 * BOTH SPELLINGS, not one. Moonshot puts the figure at the top level of
 * `usage`; OpenAI and OpenRouter nest it under `prompt_tokens_details`. The
 * normalised `cacheReadTokens` is the last resort rather than the first, so a
 * vendor the SDK maps correctly still works and a vendor it does not is not
 * silently recorded as never hitting cache.
 */
function cachedInputTokens(raw: Record<string, unknown>, usage: LanguageModelUsage | undefined): number | undefined {
  const top = raw.cached_tokens;
  if (typeof top === "number") return top;
  const nested = (raw.prompt_tokens_details as { cached_tokens?: unknown } | undefined)?.cached_tokens;
  if (typeof nested === "number") return nested;
  return usage?.inputTokenDetails?.cacheReadTokens;
}

function toLlmUsage(
  usage: LanguageModelUsage | undefined,
  raw: Record<string, unknown>
): LlmResponse["usage"] {
  return {
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    reasoningTokens: usage?.outputTokenDetails?.reasoningTokens,
    cachedInputTokens: cachedInputTokens(raw, usage),
  };
}

/**
 * The SDK's finish reasons are hyphenated where `LlmResponse` is not, and it
 * has two this interface does not model.
 *
 * `content-filter` and `error` both land on `"other"`, which is what the old
 * adapters did with any reason they did not recognise. `"other"` is returned to
 * the caller as a finished answer, so the STREAMING path deliberately refuses
 * to reach this function with `"error"` — see `runStreaming`.
 */
function toFinishReason(reason: string | undefined): LlmResponse["finishReason"] {
  return reason === "tool-calls"
    ? "tool_calls"
    : reason === "stop"
      ? "stop"
      : reason === "length"
        ? "length"
        : "other";
}

/* ── the adapter ──────────────────────────────────────────────────────────── */

export function createAiSdkProvider(config: AiSdkAdapterConfig): LlmProvider {
  const { name, tierModels } = config;

  return {
    name,

    modelFor(tier) {
      return tierModels[tier];
    },

    async chat(options: LlmChatOptions): Promise<LlmResponse> {
      const tier = options.tier ?? "medium";

      // The registry (0038) decides which model serves a tier; `tierModels` is
      // the floor when the table is empty or unreachable, so an unfinished edit
      // in the console cannot leave the reasoner with nothing to call.
      //
      // `config.name` is not decoration. Without it `pickModel` returns the best
      // model in the tier REGARDLESS OF VENDOR — the 16.0.4 defect — and this
      // adapter would POST another vendor's id to its own endpoint. It matters
      // most on failover, which re-picks MID-REQUEST, under load, on the path
      // least likely to be watched.
      //
      // `needsTools` is derived from the REQUEST, not assumed: the complexity
      // classifier sends no tools, so a tools-incapable model can still serve
      // it, and filtering unconditionally would take a usable model out of a
      // tier for a request that never needed the capability.
      const wantsTools = !!options.tools?.length;
      let picked = await pickModel(tier, { providerKey: name, needsTools: wantsTools });
      let model = picked?.modelId ?? tierModels[tier];

      // 6.16.7. Resolved ONCE per call, before the retry loop, so a failover
      // to another model in the same tier cannot silently change whether the
      // model is thinking — that would make two attempts at one question
      // answer under different rules.
      //
      // DEFAULTS TO WHAT THE CODE DID YESTERDAY. `BRAIN_THINKING_AUTO` is off
      // unless set, so shipping this changes nothing until somebody turns it
      // on — CLAUDE.md's rule for wiring a key, and the reason 15.2.2 exists.
      // An unrecognised value reads as off, the strict direction.
      // THE INTENT is resolved once, exactly as before. WHICH FRAGMENT that
      // intent produces is resolved per attempt, because failover changes the
      // MODEL and the model decides whether the lever is even accepted —
      // sending `effort` to claude-haiku-4-5 is a 400, not a no-op. Splitting
      // it this way keeps the original invariant (two attempts at one question
      // are not answered under different rules) while removing the way that
      // invariant could turn a failover into a hard failure.
      const thinkingAuto = (settingOrEnv("BRAIN_THINKING_AUTO") || "").trim().toLowerCase() === "on";
      // 16.F.46. The SETTING is read once per question; the FRAGMENT is built
      // per attempt from the current tier and model. `BRAIN_THINKING_AUTO`
      // still governs only the fast-tier behaviour — an adapter may return
      // options for other tiers regardless, which is how "high effort on
      // medium and complex" coexists with "skip deliberation on simple".
      const fastTierEnabled = thinkingAuto;

      const prompt = toPrompt(options.messages);
      const tools = toToolSet(options.tools);

      // The remaining time is recomputed per attempt, so backoff sleeps come out
      // of the budget rather than being added to it.
      const msLeft = () =>
        options.deadlineAt === undefined
          ? PER_CALL_MS
          : Math.min(PER_CALL_MS, options.deadlineAt - Date.now());

      for (let attempt = 1; ; attempt++) {
        // Declared out here because the catch reports it. Scoped inside the try,
        // referencing it from the catch is a ReferenceError that REPLACES the
        // real error — moonshot.ts's first version did exactly that and passed
        // its own eval, because the crash message happened to contain the word
        // the assertion was grepping for.
        let budget = 0;
        // 16.A.4. Whether THIS attempt put words on somebody's screen. The
        // retraction below is fired from this rather than unconditionally: a
        // request that failed before its first token has nothing to retract,
        // and a `reset` with an empty preview is a flicker nobody asked for.
        let streamedAnything = false;
        try {
          // Refuse rather than start a request that cannot finish. A doomed call
          // still occupies the socket and still delays the failure the caller is
          // waiting for, and its own abort would arrive as a network error
          // indistinguishable from the provider dropping the connection.
          budget = msLeft();
          if (budget <= 0) {
            throw new LlmError(
              name,
              `deadline exceeded before attempt ${attempt} — no time left in the request budget`,
              undefined,
              false
            );
          }

          // Per attempt, from the CURRENT tier and model — see fastTierEnabled.
          const fastTierOptions =
            config.tierProviderOptions?.(tier, model, { fastTierEnabled }) ?? null;

          // ── 16.F.34 — PROMPT CACHING, WHERE THE VENDOR NEEDS TO BE TOLD ──
          //
          // Rupash, 2026-08-31: *"use sonnet for basic/simple question for
          // default for Claude and use cache."*
          //
          // Moonshot caches AUTOMATICALLY (measured: 3,328 of 3,446 tokens).
          // Anthropic caches ONLY where the request carries an explicit
          // `cache_control` breakpoint, so on Claude this system was paying
          // full price for the same ~3,400-token prefix on every question —
          // and the only visible sign would have been the bill.
          //
          // THE BREAKPOINT GOES ON THE SYSTEM BLOCK, and that position is the
          // whole value: Anthropic's cacheable prefix is ordered
          // **tools → system → messages**, so a marker on the system block
          // covers the tool array as well. The tool array is the larger half
          // (1,855 tokens against ~1,500 for the prompt, 16.A.8), so marking
          // the tools instead would cache the smaller part and read as done.
          const cacheOptions = config.promptCacheProviderOptions?.(model) ?? null;
          // Only meaningful when there IS a lifted system prompt. Folding an
          // absent one into a message would send an empty system block.
          const cacheSystem = cacheOptions && prompt.instructions ? cacheOptions : null;

          const call = {
            model: config.languageModel(model),
            // `instructions` is a plain STRING and cannot carry provider
            // options, so when a breakpoint is wanted the same text goes in as
            // a leading system MESSAGE instead. The header above records this
            // was probed against a recording server: a leading `instructions`
            // string serialises byte for byte as a leading `role: "system"`
            // entry, so this is a change of call shape and not of what the
            // model receives.
            ...(prompt.instructions && !cacheSystem ? { instructions: prompt.instructions } : {}),
            messages: cacheSystem
              ? [
                  {
                    role: "system" as const,
                    content: prompt.instructions as string,
                    providerOptions: cacheSystem,
                  },
                  ...prompt.messages,
                ]
              : prompt.messages,
            // v7 defaults this FALSE and throws client-side on a system entry
            // inside `messages`, so folding the prompt in requires switching it
            // on. Position is preserved either way; nothing is reordered.
            ...(prompt.allowSystemInMessages || cacheSystem ? { allowSystemInMessages: true } : {}),
            ...(tools ? { tools, stopWhen: isStepCount(1) } : {}),
            // THE FLOOR, not the ceiling (0093). A reasoning model spends its
            // first output tokens thinking in a separate channel, so a cap tight
            // enough to truncate that returns EMPTY CONTENT — the classifier at
            // 8 and at 64 did exactly that on every call, and routing silently
            // fell back to medium while looking enabled.
            maxOutputTokens: Math.max(options.maxTokens ?? 4096, picked?.minCompletionTokens ?? 0),
            // ZERO, AND THIS IS LOAD-BEARING. The SDK ships its own retry layer;
            // leaving it on would re-dial a model that has just been put on
            // cooldown, and would multiply the per-attempt budget by three
            // inside a deadline the caller believes is absolute. Retries belong
            // to the loop below, which re-PICKS rather than re-dials.
            maxRetries: 0,
            // 15.4.3. The whole point: without this the call runs until Vercel
            // kills the function, and a kill mid-request never throws — so
            // ReasonerError is never constructed and writeTrace never runs. The
            // trace of a question that died mid-loop is the most diagnostic
            // thing this system produces (0049).
            abortSignal: AbortSignal.timeout(budget),
            // ── 6.16.7 — THINKING OFF FOR SIMPLE QUESTIONS ONLY ───────────
            //
            // Rupash, 2026-08-31: *"It should be based on the question. if
            // question require thinking then system should activate thinking
            // automatically but if doesn't then bydefault it is OFF."*
            //
            // The classifier already answers "does this need thinking" —
            // `router.ts` maps `simple -> cheap`, `standard -> medium`,
            // `hard -> strong`. So the tier IS the signal, and no second
            // classifier is needed: **thinking is disabled only on `cheap`.**
            //
            // MEASURED BEFORE BUILDING (probe:reasoning-effort,
            // probe:thinking-quality). On Moonshot, `thinking:
            // {type:"disabled"}` took reasoning tokens from 26 to 1 and wall
            // clock from 1,163ms to 436ms on a trivial question, and across
            // the nine v1 questions through the real tool loop: 20,532ms ->
            // 10,941ms with IDENTICAL correctness and identical tool choice.
            // Three other spellings — `reasoning_effort: low`, `minimal`, and
            // `thinking_budget: 0` — were all ACCEPTED and all inert, which is
            // the dangerous outcome: a knob that reads as working.
            //
            // PER-PROVIDER, AND ANTHROPIC DELIBERATELY DOES NOT GET IT. The
            // Claude reference is explicit that disabling thinking on Opus 5
            // has two failure modes — the model occasionally writes a tool
            // call into its VISIBLE TEXT instead of a `tool_use` block, which
            // in an agentic loop succeeds, never runs, and raises no error —
            // and that lowering `effort` is the correct lever there instead.
            // So the fragment comes from the adapter, not from here.
            ...(fastTierOptions ? { providerOptions: fastTierOptions } : {}),
            ...(config.headers ? { headers: config.headers } : {}),
          };

          // 16.A.4. THE ONLY FORK, and it is one line deep. Streaming is
          // requested ONLY when a caller supplied a sink for the tokens, so
          // every existing caller makes exactly the request it always made.
          // Both branches build the SAME `LlmResponse` through the same
          // helpers, so finish reasons, usage, tool calls and the `length` guard
          // cannot mean two different things depending on how the bytes arrived.
          return options.onDelta
            ? await runStreaming(name, call, options, model, () => {
                streamedAnything = true;
              })
            : await runBlocking(call, model);
        } catch (err) {
          // 16.A.4 — RETRACT WHAT THE FAILED ATTEMPT ALREADY SHOWED. A stream
          // that died mid-answer has put real words on somebody's screen, and
          // the retry about to happen will write them again from the start.
          // Without this the two attempts concatenate into one answer that says
          // everything twice. Fired before the classification below, because
          // every branch from here either retries or throws, and both want the
          // partial text gone.
          if (streamedAnything) options.onDiscard?.();

          // A deliberate LlmError thrown INSIDE this try — the spent-budget
          // refusal above, or a stream that ended without a finish reason — must
          // not be rewrapped as "network error" and retried. A decided outcome
          // is not a blip; rethrow it. The eval caught this before it shipped
          // once already: three attempts and 3.3 seconds to report that there
          // was no time left.
          if (err instanceof LlmError) throw err;

          // An abort is NOT a dropped connection, and retrying it is how one
          // timeout becomes three. Measured rather than read from the docs: the
          // SDK lets `AbortSignal.timeout`'s own rejection through, so this
          // arrives as a DOMException named TimeoutError — not as an AISDKError
          // subclass — which is the same shape `fetch` produced before.
          const aborted =
            err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
          if (aborted && (options.deadlineAt === undefined || msLeft() <= 0)) {
            throw new LlmError(
              name,
              `timed out after ${budget}ms on attempt ${attempt} — the request budget is spent`,
              undefined,
              false
            );
          }

          // ── 16.F.37 — A HANG IS A BUSY SIGNAL, AND IT WAS BEING RETRIED
          //    AGAINST THE SAME STALLED MODEL ─────────────────────────────
          //
          // MEASURED, not reasoned about. Every deadline refusal on record
          // lands at **100.0-100.4 seconds** — `WALL_CLOCK_BUDGET_MS` hit to
          // the tenth of a second, on 10 of 268 human questions (1 in 27) —
          // and the traces show **tools accounting for 1-2% of that wall
          // clock**, with only one to three tool calls made. So it was never
          // many rounds compounding, and never the database. It was a
          // handful of model calls, each running to its full allowance.
          //
          // The arithmetic closes exactly: `PER_CALL_MS` is 45s, and an abort
          // with budget left used to fall through to the generic network
          // retry below — same model, no cooldown. 45 + 45 + the 9s stub that
          // is all `min(PER_CALL_MS, remaining)` leaves = **~100s, three
          // attempts against one wall.**
          //
          // A 429 has always been handled correctly: cool the model, re-pick,
          // move. **A hang carries the same information** — this model is not
          // going to answer right now — and was the one overload symptom
          // treated as a blip. That asymmetry is the bug: the vendor telling
          // us it is busy and the vendor simply not replying are the same
          // fact, and only one of them was believed.
          //
          // ONLY WHEN THE ATTEMPT GOT ITS FULL ALLOWANCE. If `budget` was
          // trimmed by the caller's deadline (`min(PER_CALL_MS, remaining)`),
          // the abort was OUR clock running out, not the model stalling —
          // cooling a healthy model on that evidence would take a working
          // model out of the tier for thirty seconds because we ran late.
          // The distinction is the whole reason this is not a two-line patch.
          if (aborted && budget >= PER_CALL_MS) {
            coolDown(model);
            picked = await pickModel(tier, { providerKey: name, needsTools: wantsTools });
            const next = picked?.modelId ?? tierModels[tier];

            // ── NO ALTERNATIVE HERE MEANS STOP, NOT TRY AGAIN ─────────────
            //
            // This is the half that actually burned the budget. Re-dialling a
            // model that just produced nothing for its whole allowance costs
            // another full allowance to learn the same thing — and the ledger
            // says it never paid off: **all 12 timeouts on record spent the
            // entire 100s and none of them answered.**
            //
            // Throwing RETRYABLE hands the decision up to the reasoner, which
            // is the only layer that can do the thing actually worth doing:
            // try a DIFFERENT VENDOR. `coolDown` above is what makes that
            // work — `pickModel` skips a cooling model, so the re-resolution
            // lands somewhere else on its own.
            //
            // The budget left over is the point. Failing at ~45s leaves ~55s
            // to answer somewhere else; failing at 100s leaves nothing, which
            // is why the old behaviour could only ever produce an apology.
            if (next === model || attempt >= MAX_ATTEMPTS) {
              throw new LlmError(
                name,
                `${model} produced nothing in ${budget}ms and this provider has no other model ` +
                  `in the ${tier} tier — giving up early so the caller can try another provider`,
                undefined,
                true
              );
            }

            console.warn(
              `[${name}] ${model} produced nothing in ${budget}ms (attempt ${attempt}) — ` +
                `cooling it and switching to ${next}`
            );
            model = next;
            // A short pause only. The long wait already happened — it was the
            // attempt that just timed out.
            await sleep(Math.min(backoffMs(attempt), 1000));
            continue;
          }

          // AN HTTP FAILURE ARRIVES AS A THROW NOW, WHERE IT USED TO ARRIVE AS A
          // NON-OK RESPONSE. Same decisions, same order, one level in: a 429 or
          // a 5xx cools the model and re-picks, anything else is final.
          if (APICallError.isInstance(err) && typeof err.statusCode === "number") {
            const status = err.statusCode;

            // ── 16.F.43 — A CREDENTIAL OR QUOTA FAULT IS THE PROVIDER'S, NOT
            //    THE MODEL'S ────────────────────────────────────────────────
            //
            // Rupash: *"it should mark Anthropic as unavailable and move to
            // Moonshot … do not waste time trying models that cannot possibly
            // work."*
            //
            // FOUND LIVE, not anticipated. With the grid filled, a hard
            // question failed over from a cooling Moonshot onto Anthropic and
            // returned `400 anthropic-workspace-id is required when
            // authenticating with an identity-linked API key`. That is a
            // property of the CREDENTIAL — identical for opus, sonnet and
            // haiku alike — so walking the provider's models would have
            // produced the same 400 each time. And because a 400 is not
            // retryable, the question DIED there instead of falling through to
            // a provider that works.
            //
            // Matched on the message as well as the status because the shape
            // that actually happened was a 400, not a 401: vendors put
            // credential problems behind whatever code they like, and the
            // sentence is the part that says which kind of failure it is.
            // Deliberately narrow — an ordinary malformed-request 400 must
            // stay a decided outcome, or one bad tool schema would take a
            // whole provider out of rotation for five minutes.
            const body = `${err.responseBody ?? ""} ${err.message ?? ""}`.toLowerCase();
            const providerFault =
              status === 401 ||
              status === 403 ||
              /workspace-id is required|invalid[_ ]api[_ ]key|authentication|unauthorized|credit balance|insufficient (credits|quota|funds)|quota exceeded|billing/.test(
                body
              );

            if (providerFault) {
              coolDownProvider(name);
              // RETRYABLE so the reasoner hands the question to the NEXT
              // PROVIDER. It is emphatically not retryable against this one —
              // the cooldown above is what stops that, since every model here
              // shares the credential that just failed.
              throw new LlmError(
                name,
                `provider unavailable (HTTP ${status}): ${(err.responseBody ?? err.message).slice(0, 300)}`,
                status,
                true
              );
            }

            const retryable = status === 429 || status >= 500;
            if (!retryable || attempt >= MAX_ATTEMPTS) {
              throw new LlmError(
                name,
                `HTTP ${status}: ${(err.responseBody ?? err.message).slice(0, 400)}`,
                status,
                retryable
              );
            }

            // The model just told us it is busy. Put it on cooldown and RE-PICK,
            // rather than waiting and asking the same overloaded model again —
            // under real load there is usually an idle model in the same tier,
            // and hammering the busy one while it sits unused is the worst
            // available behaviour.
            coolDown(model);
            picked = await pickModel(tier, { providerKey: name, needsTools: wantsTools });
            const next = picked?.modelId ?? tierModels[tier];

            // Honour Retry-After when the provider sends one — guessing shorter
            // than we were told is how a rate limit becomes a ban. But if we
            // have switched to a DIFFERENT model, that instruction was about the
            // old one, so a short jittered pause is enough.
            const after = Number(err.responseHeaders?.["retry-after"]);
            const switched = next !== model;
            const waitMs = switched
              ? Math.min(backoffMs(attempt), 1000)
              : Number.isFinite(after) && after > 0
                ? Math.min(after * 1000, 5000)
                : backoffMs(attempt);

            console.warn(
              `[${name}] HTTP ${status} on ${model} (attempt ${attempt})` +
                (switched ? ` — switching to ${next}` : " — retrying the same model") +
                ` in ${waitMs}ms`
            );
            model = next;
            await sleep(waitMs);
            continue;
          }

          // A dropped connection is as retryable as a 503 and arrives as a
          // thrown TypeError rather than a status.
          if (attempt >= MAX_ATTEMPTS) {
            throw new LlmError(name, `network error: ${String(err)}`, undefined, true);
          }
          await sleep(backoffMs(attempt));
          continue;
        }
      }
    },
  };
}

/* ── the two delivery modes ───────────────────────────────────────────────── */

/**
 * The call object is assembled conditionally above (four optional keys), so it
 * has no single nameable type without restating v7's whole parameter union.
 *
 * LOOSE, AND WITH NO `eslint-disable` ABOVE IT. CLAUDE.md records three failed
 * attempts at exactly this shape in `readFixtureDates()`, and the version that
 * builds is the loose one with NO directive — because `@typescript-eslint/
 * no-explicit-any` is not a rule this project configures, and `next build`
 * treats an unknown rule name inside a disable directive as a build ERROR. That
 * is not a hypothetical: the first version of this file carried the directive
 * and failed the build with *"Definition for rule … was not found"*, in a
 * comment that claimed the rule was configured. A comment broke the deploy,
 * exactly as that section says it did before.
 */

type SdkCall = any;

async function runBlocking(call: SdkCall, requestedModel: string): Promise<LlmResponse> {
  const res = await generateText(call);
  // ALWAYS EXACTLY ONE STEP — no tool has an `execute`, so there is nothing for
  // the SDK to loop over. The step is where the vendor's own usage object
  // survives; the aggregated `res.usage` drops it.
  const step = res.steps?.[0];
  const raw = rawUsage(step);
  return {
    content: res.text ?? "",
    toolCalls: parseToolCalls(res.toolCalls as unknown as SdkToolCall[]),
    finishReason: toFinishReason(res.finishReason),
    // The id the vendor echoes back, which is what `computeCost` looks up in
    // `models.model_id`.
    model: res.response?.modelId ?? requestedModel,
    reasoning: res.reasoningText || undefined,
    usage: toLlmUsage(res.usage, raw),
  };
}

/**
 * The streamed round.
 *
 * WHAT REACHES THE SINK, AND WHAT DOES NOT. `text-delta` and `reasoning-delta`
 * are separate part types, so "reasoning is accumulated but never forwarded"
 * stops being a hand-written invariant inside a body parser and becomes a
 * choice of which part type to forward. `LlmResponse.reasoning` documents
 * visible reasoning as never sent to clients; a reasoning model emits its whole
 * thinking pass before its first content token, so a version of this that
 * forwarded both would stream the deliberation to whoever asked the question.
 * Tool-call arguments are not forwarded either — those are an internal
 * instruction to us, not something anybody asked to read.
 *
 * THE TOOL-ROUND RETRACTION IS NOT FIRED HERE, DELIBERATELY. A `finish-step`
 * reporting `finishReason: "tool-calls"` is exactly the signal for it, and
 * `reasoner.ts` already owns that decision — it fires `reset` when a tool round
 * carried prose, because it is the layer that knows the round was discarded.
 * Firing from both would emit two resets for one event and would move a
 * decision the loop currently makes into an adapter that cannot see the loop.
 * `onDiscard` here keeps its one long-standing meaning: an attempt that had
 * already streamed text has failed and is about to be retried.
 *
 * A STREAM THAT STOPS IS A FAILURE, NOT AN ANSWER. The SDK does not throw for
 * this: it emits an `error` part and resolves `finishReason` to `"error"`, so
 * returning the text accumulated so far would hand the caller a truncated
 * answer that reads as complete. Thrown instead, which is where the old
 * adapter's explicit `if (!finishReason)` guard now lives.
 */
async function runStreaming(
  name: string,
  call: SdkCall,
  options: LlmChatOptions,
  requestedModel: string,
  markStreamed: () => void
): Promise<LlmResponse> {
  let streamError: unknown;
  let stepUsage: LanguageModelUsage | undefined;

  const res = streamText({
    ...call,
    // The SDK's default `onError` writes the error to the console and the part
    // still arrives on the stream. Silenced because it is handled below, and an
    // unexplained stack trace beside a correctly-reported failure is how a real
    // error gets mistaken for noise.
    onError: () => {},
  });

  for await (const part of res.stream as AsyncIterable<any>) {
    if (part.type === "text-delta" && part.text) {
      markStreamed();
      options.onDelta?.(part.text);
    } else if (part.type === "finish-step") {
      // The step's usage is the one carrying the vendor's raw object.
      stepUsage = part.usage;
    } else if (part.type === "error") {
      streamError = part.error;
    }
  }

  // ONE `await`, NOT SIX SEPARATE ONES. Every property here is a promise, and an
  // abort rejects all of them — awaited singly, the first rejection would leave
  // the rest unhandled and Node would report an unhandledRejection for a failure
  // this code is in the middle of handling correctly. `Promise.all` attaches a
  // handler to each, so the abort surfaces once, at the call site's catch, as
  // the DOMException the deadline branch is written for.
  const [finishReason, text, reasoningText, toolCalls, usage, response] = await Promise.all([
    res.finishReason,
    res.text,
    res.reasoningText,
    res.toolCalls,
    res.usage,
    res.response,
  ]);

  if (streamError || finishReason === "error") {
    throw new LlmError(
      name,
      `the stream ended after ${(text ?? "").length} character(s) without a usable finish reason ` +
        `(${streamError instanceof Error ? streamError.message : String(streamError ?? finishReason)}) — ` +
        "treating a truncated answer as a complete one is the failure this refuses to commit",
      undefined,
      true
    );
  }

  const raw = rawUsage({ usage: stepUsage });
  return {
    content: text ?? "",
    toolCalls: parseToolCalls(toolCalls as unknown as SdkToolCall[]),
    finishReason: toFinishReason(finishReason),
    model: response?.modelId ?? requestedModel,
    reasoning: reasoningText || undefined,
    usage: toLlmUsage(stepUsage ?? usage, raw),
  };
}

