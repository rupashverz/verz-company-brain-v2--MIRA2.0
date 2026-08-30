#!/usr/bin/env node
/**
 * §16.A.4 — "Streaming through the channels. Web via SSE."
 *
 *   node evals/streaming.mjs
 *   BRAIN_URL=http://localhost:3001 node evals/streaming.mjs
 *       ^ points the live sections at a LOCAL dev server rather than whatever
 *         `.env.local` names. Use this when the change is not deployed —
 *         which, on 2026-08-25, it is not: GitHub Actions minutes are
 *         exhausted and nothing is being pushed, so `BRAIN_URL` names a
 *         deployment that predates this file.
 *
 * ── WHAT THIS SUITE IS ACTUALLY FOR ─────────────────────────────────────────
 *
 * Not "does SSE work". A stream is easy to make and easy to make WRONG in ways
 * that read as working, and the three that matter here are the three this file
 * is built around:
 *
 *   ① THE OLD CONTRACT IS UNTOUCHED. Eleven callers — the Lark webhook, n8n's
 *     workflow 02, eight eval suites and a benchmark script — send a POST and
 *     parse one JSON document. If `stream` is opt-in but the answering path
 *     changed underneath them, they break in production and not here. §5 asks
 *     the same question twice, once plainly and once streamed, and compares;
 *     §2 asks the same of the ADAPTER, offline, against a canned provider.
 *
 *   ② REDACTION IS UPSTREAM OF THE TOKENS. §3 is the whole reason this suite
 *     exists. Field-level money redaction runs on TOOL RESULTS before the model
 *     is shown them, so a streamed token cannot carry a figure the model never
 *     received. That is a claim about WHERE the boundary sits, and it is worth
 *     nothing as an argument — CLAUDE.md's `hosting` leak was exactly a
 *     redaction everybody believed was complete. So it is proven twice: from
 *     the source, that nothing rewrites the answer text after generation, and
 *     live, by asking a money question AS a person without `client.money` and
 *     walking EVERY CHUNK for the figure.
 *
 *   ③ A BROKEN STREAM IS VISIBLE. A stream that stops has no status code left
 *     to fail with, so the only honest outcomes are a terminal `error` event or
 *     a client that refuses to treat unconfirmed text as an answer. §4 asserts
 *     both halves — the route's, and the chat component's — and §2 asserts the
 *     third, that the ADAPTER refuses to hand a truncated stream back as an
 *     answer at all.
 *
 * ── §2 REPLACED NINE REGEXES OVER `moonshot.ts` (16.A.3) ────────────────────
 *
 * This suite used to pin the adapter's behaviour by matching its SOURCE TEXT,
 * which had two costs. It could only ever be a proxy — the `onDelta(` call-site
 * census would pass against an adapter forwarding reasoning through a variable
 * named `delta.content` — and, because it pinned ONE file, it is the reason
 * `lib/brain/llm/openrouter.ts` shipped unable to stream at all. §2 drives the
 * real adapter against a local canned provider instead: free, offline, still in
 * `npm run gate`, and strictly stronger. Run with `--no-live` to exercise
 * sections 1-4 alone, which is how each of those properties was proven to have
 * teeth — by breaking the implementation six ways and confirming this file goes
 * red for each.
 *
 * ── WHAT IT DELIBERATELY DOES NOT CLAIM ─────────────────────────────────────
 *
 * That a person watching the screen sees words appear one at a time. No suite
 * can assert that: it is a claim about rendering, and it was checked the only
 * way it can be, in a real browser against a real dev server. What this file
 * proves is that the SERVER emits content deltas strictly before the answer is
 * complete — which is the necessary half, and the half that can regress
 * silently.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal } from "../scripts/corpus-measure.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

let pass = 0;
let fail = 0;
const notExercised = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function skip(name, why) {
  notExercised.push(`${name} — ${why}`);
  console.log(`  ----  NOT EXERCISED: ${name} — ${why}`);
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

/** Blanks comments and string literals so a regex cannot match this repo's own
 *  prose describing the thing being searched for. CLAUDE.md records three
 *  separate incidents of a checker matching its own documentation; the copy
 *  here is the same one `evals/permission-order.mjs` uses. */
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && d === "*") {
      out += "  "; i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; }
      out += "  "; i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c; out += " "; i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += " "; i++;
    } else {
      out += c; i++;
    }
  }
  return out;
}

const read = (rel) => fs.readFileSync(path.resolve(here, "..", rel), "utf8");

console.log("\n16.A.4 — STREAMING THE WEB ANSWER, WITHOUT MOVING THE REDACTION BOUNDARY\n");

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 1 — STRUCTURE. Where streaming starts, and what it cannot reach.
 * No credentials, no network: runs in CI.
 * ═════════════════════════════════════════════════════════════════════════ */
section("1. STRUCTURE — the gates run before the stream opens, and the tokens come from one place");

const routeSrc = read("app/api/brain/ask/route.ts");
const routeClean = stripComments(routeSrc);
const reasonerClean = stripComments(read("lib/brain/reasoner.ts"));
// `lib/brain/llm/moonshot.ts` IS DELIBERATELY NOT READ HERE ANY MORE — 16.A.3.
// Nine assertions in this file used to match its source text, which is what
// stopped `lib/brain/llm/openrouter.ts` from streaming at all (a second copy of
// a parser the gate pins to one file, or move the parser and rewrite the suite
// that guards it — 16.D.1 chose neither and wrote an apology instead). §2 asks
// the adapter what it does instead of asking the file what it says.
const chatClean = stripComments(read("app/chat.tsx"));

ok(
  "the route only streams when the caller asked for it — an absent `stream` is the old JSON contract",
  /if\s*\(\s*body\.stream\s*!==\s*true\s*\)/.test(routeClean),
  "strict !== true, so a truthy string cannot switch the envelope on a JSON caller"
);

// THE ORDERING CLAIM, and it is the one that makes a 403 still possible. Every
// gate that produces an HTTP status must appear BEFORE the point at which a
// 200 text/event-stream is returned, or the refusal has nowhere to go.
{
  const streamReturn = routeClean.indexOf("new Response(stream");
  const gates = [
    // 16.F.15.2 renamed this gate: `resolveChannel` took the AGENT as a filter
    // and travelled agent -> door; `resolveDoor` filters on the KIND alone, so
    // a routing door is reachable at all. Same position, same refusal, and it
    // must still be settled before a 200 has been committed.
    ["resolveDoor(", "the door"],
    ["resolveIdentity(", "who is asking"],
    ["checkLimits(", "the rate limit and the spend cap"],
    ["guardQuestion(", "the injection guard"],
    ["buildSecurityContext(", "the security context"],
    // 16.F.15.2. WHICH AGENT answers is decided pre-flight too, and it has to
    // be: a routing door that can name no agent refuses with a 403, which has
    // nowhere to go once `200 text/event-stream` has been sent.
    ["resolveAgentForDoor(", "which agent answers"],
  ];
  ok("the streaming Response is constructed at all", streamReturn > 0, `index=${streamReturn}`);
  for (const [needle, what] of gates) {
    const at = routeClean.indexOf(needle);
    ok(
      `${what} is decided BEFORE the stream opens (so its refusal can still be an HTTP status)`,
      at > 0 && streamReturn > 0 && at < streamReturn,
      `${needle} at ${at}, stream at ${streamReturn}`
    );
  }
}

// 16.F.10's census, restated for this change: streaming must NOT have grown a
// second gateway. permission-order.mjs asserts the count across a fixed list of
// files and a NEW file would simply not be on that list, so the assertion that
// matters here is that no new route file appeared.
{
  const apiDir = path.resolve(here, "..", "app", "api", "brain");
  const entries = fs.existsSync(apiDir) ? fs.readdirSync(apiDir) : [];
  ok(
    "no parallel streaming route was created — one gateway, two ways out of it",
    !entries.some((e) => /stream/i.test(e)),
    `app/api/brain/ contains: ${entries.join(", ") || "(nothing)"}`
  );
  const builds = (routeClean.match(/\bbuildSecurityContext\(/g) ?? []).length;
  ok(
    "…and the route still builds exactly ONE security context, streamed or not",
    builds === 1,
    `${builds} construction site(s)`
  );
}

// NOTE ON EVERY REGEX BELOW. They run against COMMENT-STRIPPED source, and
// `stripComments` blanks string literals to spaces INCLUDING THE QUOTE MARKS.
// So `send("final", outcome.body)` is `send(       , outcome.body)` by the time
// a pattern sees it, and any pattern naming a literal — or requiring `\S+`
// where one used to be — can never match. That is not a hypothetical: three of
// the checks in the first draft of this file were unfalsifiable for exactly
// that reason, which is `evals/permission-order.mjs`'s own recorded lesson
// about `"allow"` arriving here a second time.
ok(
  "the answering phase returns a decided OUTCOME, so a refusal after the 200 is an `error` event rather than a lost status",
  /outcome\.kind\s*===/.test(routeClean) &&
    /NextResponse\.json\(outcome\.body,\s*\{\s*status:\s*outcome\.status\s*\}\)/.test(routeClean) &&
    /send\(\s*,\s*\{\s*\.\.\.outcome\.body,\s*status:\s*outcome\.status\s*\}\)/.test(routeClean),
  "the same outcome becomes a real HTTP status in JSON mode and a terminal error event in stream mode"
);

// CORRECTED 16.F.19 (agent-level fan-out wiring) — this used to assert
// exactly ONE `return { kind:, body: {` site, a literal from when there was
// exactly one answering-phase closure. produceFanoutAnswer() is a second,
// legitimate one (a SIBLING of produceAnswer(), not a second copy of it —
// see that function's own header) for a genuinely different answering mode,
// each with its own single outcome-construction site. The invariant that
// actually matters — "one decision site PER answering-phase closure, never
// two for the same one" — still holds and is what this now asserts:
// derived from how many `async function produce*(` closures exist, not a
// hardcoded number that goes stale the next time a mode is added.
const answeringPhaseClosures = (routeClean.match(/async function produce\w*\(/g) ?? []).length;
ok(
  "each answering-phase closure has exactly one `return { kind: \"ok\", body: {...} }` — never two for the same mode",
  answeringPhaseClosures >= 1 &&
    (routeClean.match(/return\s*\{\s*\n?\s*kind:\s*,\s*\n?\s*body:\s*\{/g) ?? []).length === answeringPhaseClosures,
  `${answeringPhaseClosures} answering-phase closure(s)`
);
ok(
  "the closing `final` event carries the SAME payload object the JSON response body is",
  /send\(\s*,\s*outcome\.body\s*\)/.test(routeClean),
  "final is sent outcome.body verbatim"
);

ok(
  "only the model lane is handed the event sink — the cache hit, the fast path and the introduction have nothing to stream",
  // stripComments BLANKS comments to spaces rather than deleting them, so this
  // distance grows with every explanatory comment inside the object literal —
  // 16.A.13.3's own `turnStartedAt` field (with its ~15-line comment two fields
  // above `onEvent`) pushed the real distance to 2,172, past the old 1,400 cap,
  // and flipped a still-true property to FAIL. 4,000 is not a tighter measurement
  // of today's object, it is deliberate headroom: this call keeps gaining
  // documented fields, and a cap sized to just clear today's number is the same
  // brittleness one field later. `direct.run(` is called exactly once in this
  // route (asserted elsewhere in this file), so widening the window cannot make
  // this match something unrelated.
  /await direct\.run\(\{[\s\S]{0,4000}?\n\s*onEvent,/.test(routeClean) &&
    !/tryFastPath\([^)]*onEvent/.test(routeClean) &&
    !/lookupAnswer\([^)]*onEvent/.test(routeClean),
  "onEvent appears on direct.run() and on no other answering path"
);

// ── WHERE THE ADAPTER'S OWN PROPERTIES ARE NOW PROVEN — 16.A.3 ─────────────
//
// Four assertions used to sit here, and every one of them matched the SOURCE
// TEXT of `lib/brain/llm/moonshot.ts`: that `stream: true` appeared inside a
// ternary on `options.onDelta`, that the literal `stream_options: {
// include_usage: true }` was in the payload builder, that there was EXACTLY ONE
// textual `onDelta(` call site spelled `onDelta(delta.content)`, and that
// `reasoning += delta.reasoning_content` appeared verbatim.
//
// 16.A.3 replaced that hand-written client with the Vercel AI SDK, and none of
// those strings exists any more — `include_usage` is now emitted by the SDK's
// own dist, and forwarding is a choice of which stream PART TYPE to pass on
// rather than a call site to count. The properties they protected are
// unchanged, so they moved rather than went: §2 exercises the real adapter
// against a canned provider and asserts each one from BEHAVIOUR.
//
// That is strictly stronger, and the difference is not academic. The old
// `onDelta(` census would have passed against an adapter that forwarded
// reasoning through a variable named `delta.content`; §2 asks whether the
// reasoning text ever arrived at the sink. It found a real defect on its first
// run — see §2's own note about Moonshot's `cached_tokens`.

ok(
  "a tool progress event carries the tool NAME and round only — never its arguments",
  /onEvent\?\.\(\{\s*type:\s*,\s*name:\s*call\.name,\s*round:\s*round \+ 1\s*\}\)/.test(reasonerClean) &&
    !/onEvent\?\.\([^)]*call\.arguments/.test(reasonerClean),
  "arguments can carry a client name; a progress line is not a disclosure channel"
);

ok(
  "…and it is emitted AFTER the out-of-scope refusal, so a tool this asker may not use is never announced",
  (() => {
    // Anchored on the GUARD, not on its warning text: the warning is inside a
    // template literal and is therefore blanked out of the cleaned source.
    const refusal = reasonerClean.search(/if\s*\(allowedTools\s*&&\s*!allowedTools\.has\(call\.name\)\)/);
    const announce = reasonerClean.search(/onEvent\?\.\(\{\s*type:\s*,\s*name:\s*call\.name/);
    return refusal > 0 && announce > 0 && announce > refusal;
  })(),
  "announcing first would put a capability they do not hold on their screen, and report work that never happened"
);

ok(
  "a round that turns out to be a tool round RETRACTS whatever it streamed",
  /if\s*\(response\.content\)\s*onEvent\?\.\(\{\s*type:\s*\}\);/.test(reasonerClean) &&
    /if\s*\(response\.content\)\s*onEvent\?\.\(\{\s*type:\s*\}\);\s*messages\.push\(\{\s*role:\s*,\s*content:\s*response\.content,\s*toolCalls/.test(reasonerClean),
  "a preamble left on screen while ai_conversations records only the final answer is a screen and a ledger disagreeing"
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 2 — THE ADAPTER, EXERCISED. 16.A.3.
 *
 * ── WHY THIS REPLACED NINE REGEXES OVER `moonshot.ts` ───────────────────────
 *
 * Every property below was pinned by matching that file's SOURCE TEXT, and each
 * of those pins was a PROXY for the property rather than the property itself.
 * The census of `onDelta(` call sites is the clearest case: it asserted that
 * exactly one existed and was spelled `onDelta(delta.content)`, which would pass
 * against an adapter that forwarded the reasoning channel through a variable
 * that happened to be named `delta.content`. What anybody actually wants to know
 * is whether the deliberation reaches the person who asked the question. So this
 * section asks: it drives the REAL `createMoonshotProvider()` against a local
 * server emitting a canned Moonshot stream, and reads what came out.
 *
 * FREE, OFFLINE, AND STILL IN `npm run gate`. No vendor, no database, no
 * credentials — the same technique `evals/provider-deadline.mjs` uses, and for
 * the same reason it uses it: asserting that the code CONTAINS a timeout proves
 * the arithmetic and nothing about whether the socket closes.
 *
 * ── IT FOUND A REAL DEFECT ON ITS FIRST RUN ─────────────────────────────────
 *
 * `@ai-sdk/openai-compatible` reads cached input tokens from
 * `usage.prompt_tokens_details.cached_tokens` — the OpenAI spelling. Moonshot
 * reports them at the TOP LEVEL as `usage.cached_tokens`. Fed a body carrying
 * `cached_tokens: 2800` the SDK reported `cacheReadTokens: 0`, which is the 0048
 * defect returning: cached input bills at a tenth of the normal rate, so every
 * cost figure would be overstated again and CLAUDE.md's 96.6% prefix-cache
 * measurement would read as zero forever while looking like a finding. No source
 * regex could have caught that. Assertion ⑤ does.
 * ═════════════════════════════════════════════════════════════════════════ */
section("2. THE ADAPTER — driven against a canned provider, because a regex over its source is a proxy");

/**
 * A Moonshot-shaped server whose behaviour is chosen per request, so one
 * listener can play "answers normally", "dies mid-stream" and "dies once then
 * answers".
 *
 * `requests` records every wire body, which is how the "streams ONLY when a
 * token sink was supplied" property is asserted — from what was SENT, not from
 * what the source says it would send.
 */
async function withCannedProvider(run) {
  const http = await import("node:http");
  const state = { mode: "stream-tool", requests: [], attempts: 0 };

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    try { state.requests.push(JSON.parse(raw)); } catch { state.requests.push(null); }
    state.attempts++;
    const ev = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const sse = () => res.writeHead(200, { "content-type": "text/event-stream" });

    // A full streamed tool round: reasoning first (a reasoning model emits its
    // whole thinking pass before its first content token), then prose, then a
    // tool call whose ARGUMENTS are split across two deltas, then usage.
    const fullStream = () => {
      sse();
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "DELIBERATION-" } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { reasoning_content: "NOBODY-ASKED-FOR" } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "Let me " } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "look that up." } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "search_clients", arguments: '{"que' } }] } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"Beauty Language"}' } }] } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      ev({ id: "1", model: "kimi-k3", choices: [], usage: { prompt_tokens: 3446, completion_tokens: 40, cached_tokens: 3328, completion_tokens_details: { reasoning_tokens: 12 } } });
      res.write("data: [DONE]\n\n");
      res.end();
    };

    if (state.mode === "stream-tool") return fullStream();
    if (state.mode === "blocking") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        id: "1", model: "kimi-k3",
        choices: [{ index: 0, finish_reason: "tool_calls", message: {
          role: "assistant", content: "Let me look that up.", reasoning_content: "DELIBERATION-NOBODY-ASKED-FOR",
          tool_calls: [{ id: "c1", type: "function", function: { name: "search_clients", arguments: '{"query":"Beauty Language"}' } }],
        } }],
        usage: { prompt_tokens: 3446, completion_tokens: 40, cached_tokens: 3328, completion_tokens_details: { reasoning_tokens: 12 } },
      }));
    }
    // Words on the screen, then the socket dies with no finish reason.
    if (state.mode === "die-mid-stream") {
      sse();
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "half an answ" } }] });
      return res.end();
    }
    // Bytes, then silence forever: the abort case. The socket stays open and
    // no finish reason ever arrives, so only the deadline ends it.
    if (state.mode === "stream-then-hang") {
      sse();
      return ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "partial " } }] });
    }
    // The retry case: the first attempt dies mid-answer, the second succeeds.
    if (state.mode === "die-then-answer") {
      if (state.attempts === 1) {
        sse();
        ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "FIRST-ATTEMPT-TEXT" } }] });
        // FLUSHED BEFORE THE SOCKET IS KILLED, AND THE DELAY IS THE WHOLE POINT.
        // `res.write()` immediately followed by `res.destroy()` discards the
        // buffered bytes, so the client sees a connection that died before its
        // first token — which is a real case, but NOT the one being tested here,
        // and the assertion below would then be vacuously satisfiable. The first
        // version of this fixture did exactly that and reported "0 retractions"
        // for an attempt that had streamed nothing. CP8, in a fixture.
        return setTimeout(() => res.destroy(), 60);
      }
      sse();
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: { content: "SECOND-ATTEMPT-TEXT" } }] });
      ev({ id: "1", model: "kimi-k3", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      ev({ id: "1", model: "kimi-k3", choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } });
      res.write("data: [DONE]\n\n");
      return res.end();
    }
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const before = { url: process.env.MOONSHOT_BASE_URL, key: process.env.MOONSHOT_API_KEY };
  process.env.MOONSHOT_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.MOONSHOT_API_KEY = process.env.MOONSHOT_API_KEY || "canned-key-not-used";
  try {
    // Imported HERE, after the env is repointed — the factory reads both at
    // construction, which is the property `evals/openrouter.mjs` also relies on.
    const { createMoonshotProvider } = await import("../lib/brain/llm/moonshot.ts");
    return await run(createMoonshotProvider(), state);
  } finally {
    server.close();
    if (before.url === undefined) delete process.env.MOONSHOT_BASE_URL;
    else process.env.MOONSHOT_BASE_URL = before.url;
    if (before.key === undefined) delete process.env.MOONSHOT_API_KEY;
    else process.env.MOONSHOT_API_KEY = before.key;
  }
}

const CANNED_TOOLS = [{
  name: "search_clients",
  description: "Find clients by company name, contact person, website domain or email.",
  parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
}];
// A conversation that already carries an assistant tool call and its result, so
// the round trip through the SDK's typed message parts is exercised rather than
// assumed — that conversion is where a tool NAME has to be recovered from the
// call id, and getting it wrong would corrupt every round after the first.
const CANNED_MESSAGES = [
  { role: "system", content: "SYSTEM PROMPT" },
  { role: "user", content: "What is on file for Beauty Language?" },
  { role: "assistant", content: "one moment", toolCalls: [{ id: "p0", name: "search_clients", arguments: { query: "earlier" } }] },
  { role: "tool", content: '{"clients":[]}', toolCallId: "p0" },
];

await withCannedProvider(async (provider, state) => {
  const deltas = [];
  let discards = 0;
  const sink = { onDelta: (t) => deltas.push(t), onDiscard: () => discards++ };

  // ── ① STREAMED, and ② BLOCKING, on the same canned answer ────────────────
  state.mode = "stream-tool";
  const streamed = await provider.chat({
    messages: CANNED_MESSAGES, tools: CANNED_TOOLS, tier: "medium",
    deadlineAt: Date.now() + 30_000, ...sink,
  });
  const streamedRequest = state.requests.at(-1);

  state.mode = "blocking";
  // WRAPPED, because the interesting failure here is a THROW. An adapter that
  // streams unconditionally sends `stream: true` to a server answering plain
  // JSON, and the stream parser dies — which without this catch takes the whole
  // suite down with a stack trace instead of naming the property that broke.
  // Proven by doing it: forcing the streaming branch on made this file crash at
  // "the stream ended after 0 character(s)", and a suite that crashes is a suite
  // whose next reader argues about the harness rather than the defect.
  let blocking = null;
  let blockingThrew = null;
  try {
    blocking = await provider.chat({
      messages: CANNED_MESSAGES, tools: CANNED_TOOLS, tier: "medium",
      deadlineAt: Date.now() + 30_000,
    });
  } catch (e) {
    blockingThrew = e;
  }
  const blockingRequest = state.requests.at(-1);
  ok(
    "a caller with no token sink still gets an answer — the old, non-streamed contract eleven callers depend on",
    blockingThrew === null && typeof blocking?.content === "string",
    blockingThrew ? `threw ${blockingThrew.constructor?.name}: ${String(blockingThrew.message).slice(0, 110)}` : "answered"
  );
  if (blockingThrew) {
    // Everything below compares the two envelopes; with one of them missing the
    // comparisons would be vacuous rather than informative.
    skip("every streamed-vs-blocking comparison", "the blocking call threw, so there is nothing to compare against");
    return;
  }

  ok(
    "the provider streams ONLY when a token sink was supplied — an absent one makes the request byte-identical to the old one",
    streamedRequest?.stream === true && blockingRequest?.stream === undefined,
    `with a sink: stream=${streamedRequest?.stream} · without: stream=${blockingRequest?.stream ?? "(absent)"}`
  );

  ok(
    "`stream_options.include_usage` reaches the wire — without it a streamed turn reports no tokens and costs nothing",
    streamedRequest?.stream_options?.include_usage === true,
    // Emitted by `createOpenAICompatible({ includeUsage: true })` and OFF by
    // default, so this is checked on the WIRE rather than in a settings object:
    // an unmeasured channel is worse than an expensive one.
    JSON.stringify(streamedRequest?.stream_options ?? null)
  );

  ok(
    "the system prompt still arrives as a leading system message, not demoted to a user turn",
    streamedRequest?.messages?.[0]?.role === "system" &&
      streamedRequest.messages[0].content === "SYSTEM PROMPT",
    // v7 refuses `role: "system"` inside `messages` and takes `instructions`
    // instead. The wire result must be identical or every answer changes in a
    // way no other test asserts.
    `messages[0] = ${JSON.stringify(streamedRequest?.messages?.[0])}`
  );

  ok(
    "…and a prior tool round survives the round trip: the assistant's tool_calls and the tool result keep their ids",
    streamedRequest?.messages?.[2]?.tool_calls?.[0]?.id === "p0" &&
      streamedRequest.messages[2].tool_calls[0].function.name === "search_clients" &&
      streamedRequest.messages[3].role === "tool" &&
      streamedRequest.messages[3].tool_call_id === "p0" &&
      streamedRequest.messages[3].content === '{"clients":[]}',
    "a tool result whose id or body changed shape would break every round after the first"
  );

  // ── ③ THE REASONING CHANNEL MUST NOT LEAK ────────────────────────────────
  // `LlmResponse` documents visible reasoning as "never sent to clients". This
  // is the assertion the old `onDelta(` census could only approximate.
  ok(
    "the sink receives ONLY assistant text — the deliberation never reaches it",
    deltas.join("") === "Let me look that up." && !deltas.join("").includes("DELIBERATION"),
    `${deltas.length} delta(s): ${JSON.stringify(deltas)}`
  );
  ok(
    "…and reasoning is still ACCUMULATED onto the response, so the classifier and cost accounting keep seeing it",
    streamed.reasoning === "DELIBERATION-NOBODY-ASKED-FOR",
    // Dropped rather than hidden would be a different bug: lib/brain/router.ts
    // reads `reasoning` for "content beats reasoning, last mention wins".
    `reasoning: ${JSON.stringify(streamed.reasoning)}`
  );
  ok(
    "…and no tool-call argument reaches the sink either — those are an instruction to us, not something anybody asked to read",
    !deltas.join("").includes("Beauty Language"),
    JSON.stringify(deltas.join(""))
  );

  // ── ④ ONE FORK, NOT TWO IMPLEMENTATIONS ──────────────────────────────────
  ok(
    "streamed and blocking produce the SAME LlmResponse for the same answer — delivery differs, meaning does not",
    streamed.content === blocking.content &&
      streamed.finishReason === blocking.finishReason &&
      streamed.model === blocking.model &&
      JSON.stringify(streamed.toolCalls) === JSON.stringify(blocking.toolCalls) &&
      JSON.stringify(streamed.usage) === JSON.stringify(blocking.usage),
    `streamed=${JSON.stringify({ c: streamed.content, f: streamed.finishReason, t: streamed.toolCalls, u: streamed.usage })}`
  );
  ok(
    "tool-call arguments split across deltas are reassembled, not truncated at the first fragment",
    streamed.toolCalls.length === 1 &&
      streamed.toolCalls[0].name === "search_clients" &&
      streamed.toolCalls[0].arguments?.query === "Beauty Language" &&
      !("__unparsed" in streamed.toolCalls[0].arguments),
    // '{"que' + 'ry":"Beauty Language"}'. A parser that concatenated two
    // concurrent calls' fragments would produce `__unparsed`, and the model
    // would be told its own tool call was malformed.
    JSON.stringify(streamed.toolCalls)
  );

  // ── ⑤ USAGE SURVIVES A STREAMED TURN, INCLUDING MOONSHOT'S OWN SPELLING ──
  ok(
    "usage is accounted on a streamed turn, so it cannot be invisible to assistants.spend_cap_usd",
    streamed.usage.inputTokens === 3446 && streamed.usage.outputTokens === 40,
    JSON.stringify(streamed.usage)
  );
  ok(
    "…and Moonshot's TOP-LEVEL `cached_tokens` is read — the SDK only knows the nested OpenAI spelling",
    streamed.usage.cachedInputTokens === 3328,
    // 3328 of 3446 is CLAUDE.md's own measured prefix-cache figure. Reading 0
    // here is the 0048 defect returning: cached input bills at a tenth of the
    // normal rate, so every cost figure would be overstated and the caching
    // measurement would read as zero forever while looking like a finding.
    `cachedInputTokens=${streamed.usage.cachedInputTokens} (expected 3328)`
  );
  ok(
    "…and reasoning tokens survive too",
    streamed.usage.reasoningTokens === 12,
    `reasoningTokens=${streamed.usage.reasoningTokens}`
  );

  // ── ⑥ A STREAM THAT STOPS IS A FAILURE, NOT AN ANSWER ────────────────────
  state.mode = "die-mid-stream";
  const dyingDeltas = [];
  let dyingDiscards = 0;
  let thrown = null;
  try {
    await provider.chat({
      messages: CANNED_MESSAGES, tools: CANNED_TOOLS, tier: "medium",
      deadlineAt: Date.now() + 30_000,
      onDelta: (t) => dyingDeltas.push(t),
      onDiscard: () => dyingDiscards++,
    });
  } catch (e) {
    thrown = e;
  }
  ok(
    "a stream that ends without a finish reason THROWS rather than returning the text it managed",
    thrown !== null && thrown.constructor?.name === "LlmError",
    // The SDK does NOT throw for this: it emits an `error` part and resolves
    // finishReason to "error", so a consumer that only reads the text gets a
    // truncated answer that looks complete.
    thrown ? `${thrown.constructor?.name}: ${String(thrown.message).slice(0, 90)}` : "returned normally"
  );
  ok(
    "…and it says how much it had, so the failure is diagnosable rather than generic",
    thrown !== null && /without a usable finish reason/i.test(String(thrown.message)),
    String(thrown?.message ?? "").slice(0, 120)
  );
  ok(
    "…and the words it had already put on the screen are RETRACTED",
    dyingDeltas.length > 0 && dyingDiscards === 1,
    `${dyingDeltas.length} delta(s) streamed, ${dyingDiscards} retraction(s)`
  );

  // ── ⑥b THE BRANCH NO PRODUCTION CALLER REACHES ───────────────────────────
  //
  // v7 refuses `role: "system"` inside `messages` unless `allowSystemInMessages`
  // is on, so `toPrompt` lifts a LEADING run of system messages into
  // `instructions` — which is what both real callers (the reasoner and the
  // complexity classifier) send. A system message appearing mid-conversation
  // cannot be lifted without MOVING it, so that branch keeps every message in
  // place and switches the flag on instead.
  //
  // Asserted directly because nothing else can reach it: `LlmMessage` permits
  // the shape, no caller produces it today, and a branch with no caller and no
  // test is a branch that silently stops working. The failure it prevents is
  // not subtle — an `AI_InvalidPromptError` thrown client-side, before a socket
  // opens, on every request from whichever future caller writes one.
  {
    const { toPrompt } = await import("../lib/brain/llm/ai-sdk.ts");
    const leading = toPrompt([
      { role: "system", content: "S" },
      { role: "user", content: "u" },
    ]);
    ok(
      "a LEADING system message is lifted into `instructions`, which is what v7 requires",
      leading.instructions === "S" &&
        leading.allowSystemInMessages === false &&
        leading.messages.length === 1 &&
        leading.messages[0].role === "user",
      `instructions=${JSON.stringify(leading.instructions)} roles=[${leading.messages.map((m) => m.role).join(",")}]`
    );
    const midway = toPrompt([
      { role: "system", content: "S1" },
      { role: "user", content: "u" },
      { role: "system", content: "S2" },
      { role: "user", content: "u2" },
    ]);
    ok(
      "…and a MID-CONVERSATION one is left exactly where it was, with the flag switched on instead of being moved",
      midway.instructions === undefined &&
        midway.allowSystemInMessages === true &&
        midway.messages.map((m) => m.role).join(",") === "system,user,system,user",
      `instructions=${JSON.stringify(midway.instructions)} allow=${midway.allowSystemInMessages} roles=[${midway.messages.map((m) => m.role).join(",")}]`
    );
  }

  // ── ⑦ A STREAM DYING MID-ANSWER GETS THE SAME ATTEMPTS AS A DEAD SOCKET ──
  // The regression this replaces: 16.A.4's first version read the streamed body
  // AFTER the retry loop, so a streamed question got ONE attempt where a
  // blocking question gets three. That is a BEHAVIOUR, and it is measured here
  // by killing a stream mid-answer and counting what the caller ends up with.
  state.mode = "die-then-answer";
  state.attempts = 0;
  const retryDeltas = [];
  let retryDiscards = 0;
  const retried = await provider.chat({
    messages: CANNED_MESSAGES, tools: CANNED_TOOLS, tier: "medium",
    deadlineAt: Date.now() + 30_000,
    onDelta: (t) => retryDeltas.push(t),
    onDiscard: () => retryDiscards++,
  });
  ok(
    "a stream that dies mid-answer is RETRIED, exactly like a connection dropping before the first byte",
    state.attempts === 2 && retried.content === "SECOND-ATTEMPT-TEXT",
    `${state.attempts} attempt(s), answer=${JSON.stringify(retried.content)}`
  );
  ok(
    "…and the dead attempt's words are retracted exactly once, so the two attempts cannot concatenate",
    retryDiscards === 1 && retryDeltas.includes("FIRST-ATTEMPT-TEXT") && retryDeltas.includes("SECOND-ATTEMPT-TEXT"),
    `${retryDiscards} retraction(s) across ${retryDeltas.length} delta(s): ${JSON.stringify(retryDeltas)}`
  );

  // ── ⑧ THE DEADLINE FIRING **DURING** A STREAM ────────────────────────────
  //
  // `evals/provider-deadline.mjs` proves the budget aborts a call that never
  // answered. This is the other shape and nothing exercised it: bytes arrive,
  // the sink is called, and THEN the provider goes silent until the deadline.
  //
  // WHY IT IS WORTH ITS OWN CASE. Under the AI SDK a streamed result exposes a
  // dozen promise-valued properties, and an abort rejects EVERY one of them. A
  // consumer that awaits them one at a time leaves the rest unhandled, and an
  // unhandled rejection is FATAL on Node 24 — so the failure mode is not a bad
  // answer, it is the serverless function dying with no `ai_conversations` row,
  // no trace, and no reply. That is the 2026-08-20 Lark incident's shape
  // exactly: not an error, silence. `runStreaming` settles them together for
  // this reason, and this case is what keeps that true.
  state.mode = "stream-then-hang";
  const hungDeltas = [];
  let hungDiscards = 0;
  let unhandled = null;
  const onUnhandled = (r) => { unhandled = r; };
  process.on("unhandledRejection", onUnhandled);
  let hungThrew = null;
  const hungStart = Date.now();
  try {
    await provider.chat({
      messages: CANNED_MESSAGES, tools: CANNED_TOOLS, tier: "medium",
      deadlineAt: Date.now() + 2_500,
      onDelta: (t) => hungDeltas.push(t),
      onDiscard: () => hungDiscards++,
    });
  } catch (e) {
    hungThrew = e;
  }
  // A stray rejection surfaces on a later microtask turn than the throw, so it
  // is given one before the listener comes off.
  await new Promise((r) => setTimeout(r, 500));
  process.off("unhandledRejection", onUnhandled);

  ok(
    "a stream that delivers bytes and then goes silent is ended by the deadline, as an LlmError",
    hungThrew !== null && hungThrew.constructor?.name === "LlmError" && /timed out after \d+ms/.test(String(hungThrew.message)),
    hungThrew ? `${Date.now() - hungStart}ms · ${String(hungThrew.message).slice(0, 95)}` : "did not throw"
  );
  ok(
    "…and the partial words are retracted rather than left standing under an error",
    hungDeltas.length > 0 && hungDiscards === 1,
    `${hungDeltas.length} delta(s), ${hungDiscards} retraction(s)`
  );
  ok(
    "…and NOTHING is left unhandled — an unhandled rejection here kills the function, losing the row AND the trace",
    unhandled === null,
    unhandled ? `${unhandled?.constructor?.name}: ${String(unhandled?.message ?? unhandled).slice(0, 90)}` : "clean"
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 3 — REDACTION IS UPSTREAM OF THE TOKENS (the structural half).
 * ═════════════════════════════════════════════════════════════════════════ */
section("3. REDACTION — proven to sit BEFORE the model, so no token can carry what the model never saw");

const toolsClean = stripComments(read("lib/brain/tools.ts"));

ok(
  "field-level redaction runs inside executeBrainTool, on the TOOL RESULT",
  (toolsClean.match(/redactMoney\(/g) ?? []).length >= 3,
  `${(toolsClean.match(/redactMoney\(/g) ?? []).length} redactMoney call site(s) in tools.ts`
);

ok(
  "the reasoner hands executeBrainTool the request's capability set, and does so BEFORE the result reaches the model",
  (() => {
    // NOT `await executeBrainTool(` since 2026-08-29. A round's tools are
    // dispatched together in a pre-pass and the promise is stored, so the call
    // is no longer written with `await` in front of it — the loop awaits the
    // stored promise instead.
    //
    // The ORDER this asserts is untouched: the capability set still reaches
    // executeBrainTool, and the result still reaches the model only afterwards,
    // because the tool-result `messages.push` happens in the loop below the
    // dispatch. Redaction runs inside executeBrainTool either way.
    const call = reasonerClean.indexOf("executeBrainTool(supabase");
    const push = reasonerClean.indexOf("messages.push({", call);
    return call > 0 && push > call && /executeBrainTool\(\s*supabase,\s*call\.name,\s*call\.arguments,\s*capabilities/.test(reasonerClean);
  })(),
  "the tool result is redacted, then pushed onto the conversation — not the other way round"
);

// THE CLAIM THAT MAKES STREAMING SAFE, stated as an absence and checked as one.
// If anything rewrote `answer` after the model produced it, streaming that text
// as it was generated would publish the pre-redaction version — and the "fix"
// would arrive after the leak. Nothing does. `guardAnswer` reads it and decides
// only whether it may be CACHED; it never rewrites it and never refuses.
ok(
  "NOTHING rewrites the answer text after generation — so there is no window between a token and its redaction",
  !/answer\s*=\s*(redact|strip|sanitis|sanitiz|scrub)/i.test(routeClean),
  "no post-generation rewrite of `answer` in the route"
);
ok(
  "…and the one thing that DOES read the finished answer only decides cacheability",
  /const answerGuard = guardAnswer\(answer, injectionMode\);/.test(routeClean) &&
    !/answer\s*=\s*answerGuard/.test(routeClean),
  "guardAnswer never refuses and never rewrites — see its own header"
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 4 — A BROKEN STREAM IS VISIBLE, on both sides of the wire.
 * ═════════════════════════════════════════════════════════════════════════ */
section("4. FAILURE — a stream that stops must not read as a finished answer");

// ── THREE MORE ADAPTER PINS THAT MOVED TO §2 — 16.A.3 ─────────────────────
//
// These read `moonshot.ts` by literal substring and by the ORDER of three
// strings inside it: `res = await fetch(`, `streamedBody = await
// readStreamedBody(` and `} catch (netErr) {`, plus the declaration order of
// `readStreamedBody` and `toWireMessages`. They existed because a real
// regression shipped past review — the first version of 16.A.4 read the
// streamed body AFTER the retry loop and wrapped an abort in its own
// `LlmError`, which together gave a streamed question ONE attempt where a
// blocking question gets three. Observed live on 2026-08-25: a real question
// aborted at 45s mid-generation and returned the deadline sentence at 56s
// instead of trying again.
//
// The regression is a BEHAVIOUR — "a stream that dies mid-answer gets the same
// number of attempts as a connection that dies before the first byte" — and §2
// now asserts it by killing a stream mid-answer and counting the attempts. An
// ordering check over three substrings could only ever have been a proxy for
// that, and it is a proxy that stops meaning anything the moment the file is
// written differently, which is exactly what happened.

ok(
  "…and the retraction lands on the same `reset` the tool-round retraction uses",
  /const onDiscard = onEvent\s*\?\s*\(\)\s*=>\s*onEvent\(\{\s*type:\s*\}\)/.test(reasonerClean),
  "two events the caller would have to handle identically is one event"
);

ok(
  "the route always sends something terminal — a backstop catch wraps the whole streamed run",
  (() => {
    // The `send("error", …)` inside the backstop catch, matched on shape: the
    // literal event name is blanked, so the identifying part is the message it
    // builds from the caught error alongside a 500.
    const flat = routeClean.replace(/\s+/g, " ");
    return /\} catch \(e\) \{[\s\S]{0,400}?send\( , \{ error: [\s\S]{0,200}?status: 500/.test(flat);
  })(),
  "a stream that simply stops leaves the UI spinning forever — the 2026-08-20 Lark incident's shape: not an error, silence"
);

ok(
  "the client refuses to treat unconfirmed text as an answer (no `final` event => an error, never a success)",
  /if\s*\(!sawFinal\)\s*\{/.test(chatClean) && /throw new Error\(/.test(chatClean),
  "a truncated answer that reads as complete is the worst outcome available here"
);

ok(
  "…and a partially-streamed turn is LABELLED incomplete rather than silently kept or silently dropped",
  /incomplete:\s*true/.test(chatClean) && /t\.incomplete\s*&&/.test(chatClean),
  "words already read cannot be unread; hiding them just makes the error mysterious"
);

ok(
  "the client renders the answer from `final`, not from the deltas it assembled",
  /text:\s*String\(data\.answer\s*\?\?\s*preview\)/.test(chatClean),
  "otherwise the component becomes a second place that decides what MIRA said"
);

// MOVED BY 16.A.15, AND THE ASSERTION MOVED WITH IT. This lived inline in
// `app/chat.tsx` until the Lark card consumer needed the identical reader; a
// second copy of "where does one event end" is the shape this repo keeps paying
// for, and the way it fails here is that ONE channel silently truncates an
// answer. So the rule is asserted where it now lives, and the second check
// below is the one that keeps it from being re-copied.
ok(
  "SSE frames are split on the blank-line separator, not on single newlines",
  /this\.buffered\.indexOf\(\s*\)/.test(stripComments(read("lib/sse-frames.ts"))) &&
    /indexOf\("\\n\\n"\)/.test(read("lib/sse-frames.ts")),
  "splitting on \\n turns a payload delivered in two TCP segments into a parse error mid-answer"
);

ok(
  "…and there is exactly ONE decoder: the web client and the Lark card consumer both use it",
  /new SseDecoder\(\)/.test(chatClean) &&
    /new SseDecoder\(\)/.test(stripComments(read("lib/integrations/lark-answer-stream.ts"))) &&
    !/indexOf\("\\n\\n"\)/.test(read("app/chat.tsx")),
  "two channels reconstructing events differently is two channels disagreeing about what MIRA said"
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 5 — LIVE. Both envelopes, and the redaction walk over every chunk.
 * ═════════════════════════════════════════════════════════════════════════ */

/**
 * Reads an SSE response into its events.
 *
 * EVERY CHUNK IS KEPT SEPARATELY — the point of §5 is to walk each one, not the
 * concatenation, because a figure split across two deltas is still a figure
 * that was sent.
 *
 * `startedAt` IS PASSED IN, and the first version of this got it wrong in a way
 * worth recording. Taking the clock here starts it after `await fetch(...)` has
 * resolved — and `fetch` resolves on HEADERS, which Next does not flush until
 * the first chunk is enqueued. So a genuinely slow answer reported "first delta
 * at 1ms": the headers and the first delta arrived together, and the whole wait
 * before them was outside the measurement. The number that means anything is
 * measured from the moment the request left.
 *
 * `reset` IS HONOURED, exactly as the chat component honours it. A run where
 * the model wrote a preamble and then called a tool has deltas that were
 * explicitly retracted, and an assertion that concatenated them anyway would be
 * comparing the final answer against text the server already said was void.
 */
async function readSse(res, startedAt) {
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  let firstDeltaAt = null;
  let finalAt = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffered.indexOf("\n\n")) >= 0) {
      const frame = buffered.slice(0, sep);
      buffered = buffered.slice(sep + 2);
      let name = "message";
      let raw = "";
      for (const line of frame.split("\n")) {
        const clean = line.replace(/\r$/, "");
        if (clean.startsWith("event:")) name = clean.slice(6).trim();
        else if (clean.startsWith("data:")) raw += clean.slice(5).trim();
      }
      if (!raw) continue;
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      if (name === "delta" && firstDeltaAt === null) firstDeltaAt = Date.now() - startedAt;
      if (name === "final") finalAt = Date.now() - startedAt;
      events.push({ name, data, atMs: Date.now() - startedAt });
    }
  }
  // The deltas that SURVIVED — everything after the last retraction, which is
  // what a client is left showing and therefore the only set that can be
  // compared against the authoritative answer.
  const lastReset = events.map((e) => e.name).lastIndexOf("reset");
  const live = events.slice(lastReset + 1).filter((e) => e.name === "delta");
  const firstLiveDeltaAt = live.length ? live[0].atMs : null;
  return { events, live, firstDeltaAt, firstLiveDeltaAt, finalAt, resets: lastReset >= 0 };
}

/** True when this turn never actually produced a model-written answer — the
 *  deadline sentence, the cut-off sentence, or the ran-out-of-rounds sentence.
 *  Those are legitimate outcomes with nothing to reconstruct and no usage to
 *  account, so the assertions about both are NOT_EXERCISED rather than failed:
 *  a suite that reports a provider having a slow minute as a code defect is a
 *  suite people learn to ignore. */
const NO_MODEL_ANSWER = /taking longer than usual|was cut off before it finished|wasn't able to settle on an answer/i;

async function sectionLive() {
  section("5. LIVE — the same question through both envelopes, and every chunk walked for money");

  // `--no-live`, the same flag `evals/guard-injection.mjs` carries and for the
  // same reason: sections 1-4 are free and offline, and §2 in particular is
  // proven by BREAKING the adapter in each dimension and confirming this suite
  // goes red. Six deliberate breakages should not cost eighteen live questions.
  if (process.argv.includes("--no-live")) {
    skip("every live section", "--no-live was passed; sections 1-4 are unaffected and ran in full");
    return;
  }

  let env;
  try {
    env = loadEnvLocal();
  } catch (e) {
    skip("everything live", "no .env.local — " + (e instanceof Error ? e.message : String(e)));
    return;
  }
  const baseUrl = process.env.BRAIN_URL || env.BRAIN_URL || env.BRAIN_BASE_URL;
  const token = env.BRAIN_SERVICE_TOKEN;
  if (!baseUrl || !token) {
    skip("everything live", "no BRAIN_URL/BRAIN_SERVICE_TOKEN in this environment (expected in CI)");
    return;
  }
  console.log(`  ---- against ${baseUrl}`);

  const { v2Client } = await import("../scripts/corpus-measure.mjs");
  const sb = v2Client(env);

  const post = (payload, extra = {}) =>
    fetch(`${baseUrl}/api/brain/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-service-token": token, ...extra },
      body: JSON.stringify({ channel: "api", source: "eval", ...payload }),
    });

  // ── ① THE OLD CONTRACT ───────────────────────────────────────────────────
  // Asked WITHOUT `stream`, exactly as eleven existing callers do.
  let blockingJson = null;
  try {
    const res = await post({ question: "Who are you?" });
    ok("a request with no `stream` field still answers 200 with a JSON body", res.status === 200,
      `status=${res.status} content-type=${res.headers.get("content-type")}`);
    ok("…and its content type is still JSON, not text/event-stream",
      /application\/json/.test(res.headers.get("content-type") ?? ""),
      res.headers.get("content-type") ?? "(none)");
    blockingJson = await res.json();
    ok("…and it carries the fields every existing caller reads",
      typeof blockingJson.answer === "string" && "conversationId" in blockingJson && "latencyMs" in blockingJson,
      `keys: ${Object.keys(blockingJson).join(", ")}`);
  } catch (e) {
    ok("the blocking request reached the API", false, String(e));
  }

  // ── ② THE SAME QUESTION, STREAMED ────────────────────────────────────────
  // ── DOES THE TARGET ACTUALLY HAVE THIS CODE? ─────────────────────────────
  //
  // `BRAIN_URL` names a DEPLOYMENT, and this suite runs inside `npm run gate`,
  // which runs before anything is deployed. So the ordinary state of the world
  // for a wave that has not shipped yet is: the code in this checkout streams,
  // and the URL in `.env.local` does not. Nine hard failures against a
  // deployment that simply predates the feature is a suite people learn to
  // ignore — and the static sections above have ALREADY proven the code here
  // implements it, which is the half a gate can meaningfully hold.
  //
  // Reported as NOT EXERCISED and named precisely, because the same symptom has
  // a second cause worth distinguishing out loud: streaming having regressed on
  // a deployment that used to have it. Whoever reads this line has to decide
  // which, and the line says so.
  let streamed = null;
  let targetStreams = false;
  try {
    const t0 = Date.now();
    const res = await post({ question: "Who are you?", stream: true });
    targetStreams =
      res.status === 200 && /text\/event-stream/.test(res.headers.get("content-type") ?? "");
    if (!targetStreams) {
      await res.text().catch(() => "");
      skip(
        "every live streaming check",
        `${baseUrl} answered \`stream: true\` with ${res.status} ${res.headers.get("content-type")} — ` +
          "either it predates 16.A.4 (expected before this wave deploys; re-run with " +
          "BRAIN_URL=http://localhost:3001 against a dev server) or streaming has regressed there. " +
          "Sections 1-3 read this checkout's source and are unaffected"
      );
      return;
    }
    ok("a request WITH `stream: true` answers 200 text/event-stream", true,
      `status=${res.status} content-type=${res.headers.get("content-type")}`);
    streamed = await readSse(res, t0);
    const final = streamed.events.find((e) => e.name === "final");
    ok("…and it ends with a `final` event carrying the answer", Boolean(final?.data?.answer),
      final ? `${String(final.data.answer).slice(0, 60)}…` : `events: ${streamed.events.map((e) => e.name).join(",")}`);
    // THE IDENTITY QUESTION IS ANSWERED FROM A STORED STRING with no model
    // anywhere, which is exactly why it is the right probe for envelope
    // equivalence: the two answers must be IDENTICAL, and any difference is
    // the envelope's fault rather than the model's non-determinism.
    ok(
      "the streamed answer is byte-identical to the blocking one for a question no model touches",
      Boolean(final) && Boolean(blockingJson) && final.data.answer === blockingJson.answer,
      Boolean(final) && Boolean(blockingJson)
        ? `streamed ${String(final.data.answer).length} chars vs blocking ${String(blockingJson.answer).length}`
        : "one of the two requests did not complete"
    );
  } catch (e) {
    ok("the streamed request reached the API", false, String(e));
  }

  // ── ③ TOKENS BEFORE THE ANSWER IS COMPLETE ───────────────────────────────
  // A real question, so a model actually generates prose. This is the claim a
  // browser confirms visually and this suite confirms on the wire: `delta`
  // events arrive strictly before `final`.
  try {
    const t0 = Date.now();
    // A question no fast-path rule recognises (16.A.6 needs a "when does…" /
    // "contact person of…" / "hours … remain" opener), so it genuinely reaches
    // the model and genuinely calls a tool.
    const res = await post({ question: "What is Verz's process for a Cloudflare cache purge?", stream: true });
    if (res.status !== 200) {
      ok("the streamed model question was answered", false, `status=${res.status}`);
    } else {
      const run = await readSse(res, t0);
      const final = run.events.find((e) => e.name === "final");
      const errored = run.events.find((e) => e.name === "error");
      const answer = String(final?.data?.answer ?? "");
      if (errored) {
        skip("incremental delivery on a real model question", `the run errored: ${String(errored.data?.error).slice(0, 120)}`);
      } else if (NO_MODEL_ANSWER.test(answer)) {
        // The provider was slow enough that the run gave up. A real outcome
        // with a correct, honest sentence — and nothing to say about
        // reconstruction or usage, because no model finished writing anything.
        skip(
          "incremental delivery on a real model question",
          `the run ended on a no-model outcome (${answer.slice(0, 60)}…) — re-run; this measures the provider, not the code`
        );
      } else {
        ok("a real model question produces MANY content deltas, not one",
          run.live.length > 1, `${run.live.length} surviving delta event(s)${run.resets ? " (after a retraction)" : ""}`);
        ok("the first delta arrives strictly BEFORE the answer is complete — this is the whole item",
          run.firstDeltaAt !== null && run.finalAt !== null && run.firstDeltaAt < run.finalAt,
          `first delta at ${run.firstDeltaAt}ms, final at ${run.finalAt}ms — ${
            run.finalAt !== null && run.firstDeltaAt !== null ? run.finalAt - run.firstDeltaAt : "?"
          }ms of the wait spent watching words arrive rather than waiting`);
        // ── CORRECTED 2026-08-30. This asserted `assembled === answer` and
        //    had been failing since the provenance/citation footer shipped,
        //    unseen because this live section self-skips under GATE_OFFLINE
        //    (the pre-push hook) and in CI (no credentials). It was found by
        //    running the FULL gate with credentials, which had not happened
        //    since that feature landed.
        //
        //    Equality was never the right property. TWO suffixes are appended
        //    after the model stops writing, both deliberately and both
        //    documented: the provenance/citation footer (route.ts, before the
        //    conversation insert, because it is a fact about THIS answer) and
        //    `withDisclaimer` (at delivery, after the cache write, so a cache
        //    HIT carries it too). Neither can stream — the footer is composed
        //    from the finished text by `citationsUsedIn`, so it does not exist
        //    until the last token has arrived.
        //
        //    The real property, and a stricter one than equality was: the
        //    preview must be a faithful PREFIX, and the part the viewer did
        //    not watch arrive must be ONLY those two known suffixes. Arbitrary
        //    drift between preview and final still fails.
        const { AI_DISCLAIMER } = await import("../lib/brain/disclaimer.ts");
        const assembled = run.live.map((d) => d.data.text).join("");
        ok("the surviving deltas are a faithful PREFIX of the authoritative answer (the preview was not lying)",
          assembled.length > 0 && answer.startsWith(assembled),
          `assembled ${assembled.length} chars vs final ${answer.length}`);
        {
          const tail = answer.slice(assembled.length);
          ok("…and everything the stream did NOT carry is the footer and the disclaimer, nothing else",
            tail === "" || (tail.startsWith("\n\n---\n\n") && (tail.includes("Sources:") || tail.includes(AI_DISCLAIMER))),
            tail === "" ? "no suffix at all" : `${tail.length} chars: ${JSON.stringify(tail.slice(0, 72))}`);
        }
        ok("the trace was still written for a streamed turn — streaming changes delivery, not recording",
          Boolean(final?.data?.conversationId),
          final ? `conversationId=${final.data.conversationId}` : "no final");
        if (final?.data?.conversationId) {
          const { data: row, error: rowErr } = await sb
            .from("ai_conversations")
            .select("answer, lane, model_used, input_tokens, output_tokens, cost_usd")
            .eq("id", final.data.conversationId)
            .maybeSingle();
          if (rowErr) ok("could read the conversation row back", false, rowErr.message);
          // CORRECTED 2026-08-30, same cause as the prefix check above and
          // the same direction. The row is written BEFORE `withDisclaimer`
          // runs, and route.ts says why in full: the disclaimer is appended at
          // the delivery boundary so that a CACHE HIT carries it too —
          // appending it before the cache write "would have given it to the
          // first asker only". So the stored answer legitimately lacks that
          // one constant, and equality could only have held by breaking that.
          //
          // Still asserted, not waived: the row must be a PREFIX of what was
          // delivered, and the difference must be exactly the disclaimer. A
          // row that stored something else — a truncation, a different lane's
          // text — fails here as loudly as it did before.
          {
            const stored = String(row?.answer ?? "");
            const extra = row && answer.startsWith(stored) ? answer.slice(stored.length) : null;
            ok("…and the row's `answer` is what the stream delivered, minus only the delivery-time disclaimer",
              extra !== null && (extra === "" || extra.includes(AI_DISCLAIMER)),
              row
                ? `stored ${stored.length} vs delivered ${answer.length} · lane=${row.lane} model=${row.model_used}` +
                  (extra === null ? " — STORED IS NOT A PREFIX OF DELIVERED" : ` — extra: ${JSON.stringify((extra ?? "").slice(0, 60))}`)
                : "no row");
          }
          ok("…and usage was accounted for the streamed turn (stream_options.include_usage is doing its job)",
            Boolean(row) && (row.input_tokens ?? 0) > 0 && (row.output_tokens ?? 0) > 0,
            row ? `in=${row.input_tokens} out=${row.output_tokens} cost=${row.cost_usd}` : "no row");
        }
      }
    }
  } catch (e) {
    ok("the streamed model question reached the API", false, String(e));
  }

  // ── ④ REDACTION, WALKED CHUNK BY CHUNK ───────────────────────────────────
  // The technique is `evals/money-redaction.mjs`'s, pointed at a stream: prove
  // the target CARRIES money first (CP8 — an empty row cannot corroborate, and
  // "no money in the answer" about a client with no money is a vacuous pass),
  // then ask as somebody who may not see it, then walk every chunk.
  section("6. LIVE — the redaction proof, over every chunk rather than over the finished answer");

  // `role_capabilities(role_key, capability_key)`, NOT `roles.capabilities` —
  // the first version of this file asked for a column that does not exist and
  // did not destructure `error`, so PostgREST returned null data and "no
  // restricted employee found" read exactly like a directory with no such
  // person in it. CLAUDE.md counts five prior instances of that trap; this is
  // the sixth, and the fix is the one that file already prescribes: check the
  // error every time.
  const { data: rc, error: rcErr } = await sb.from("role_capabilities").select("role_key, capability_key");
  if (rcErr) ok("could read role_capabilities to pick a restricted asker", false, rcErr.message);
  const byRole = new Map();
  for (const r of rc ?? []) {
    if (!byRole.has(r.role_key)) byRole.set(r.role_key, new Set());
    byRole.get(r.role_key).add(r.capability_key);
  }
  // Without `client.money` but WITH `client.records`: otherwise the answer is
  // empty for a reason that has nothing to do with redaction, and this section
  // congratulates itself on a lookup that was never allowed to run.
  const restricted = [...byRole.entries()]
    .filter(([, caps]) => !caps.has("client.money") && caps.has("client.records"))
    .map(([role]) => role);
  let asker = null;
  if (restricted.length) {
    const { data: emps } = await sb
      .from("employees")
      .select("email, full_name, role_key")
      .in("role_key", restricted)
      .eq("active", true)
      .eq("is_super_admin", false)
      .not("email", "is", null)
      .order("email")
      .limit(1);
    asker = emps?.[0] ?? null;
  }

  const { data: priced } = await sb
    .from("maintenance_plans")
    .select("client_id, contract_value, clients(name)")
    .not("contract_value", "is", null)
    .gt("contract_value", 1000)
    .order("contract_value", { ascending: false })
    .limit(1);
  const target = priced?.[0] ?? null;

  ok("a real client with a real contract value exists to aim the probe at — otherwise this section proves nothing",
    Boolean(target),
    target ? `${target.clients?.name ?? target.client_id} at ${target.contract_value}` : "no priced maintenance plan found");
  ok("a real employee WITHOUT client.money exists to ask as",
    Boolean(asker),
    asker ? `${asker.email} (role=${asker.role_key})` : "no restricted employee found");

  if (!asker || !target) {
    skip("the streamed redaction walk", "no restricted employee and/or no priced client — the probe would pass vacuously");
    return;
  }

  const figure = String(target.contract_value);
  // Every spelling a model might reach for. `2500` in the row can be written
  // "2500", "2,500", "2500.00" or "$2,500" in prose, and a walk that only looked
  // for the raw digits would pass on three of the four.
  const whole = figure.split(".")[0];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const forbidden = [figure, whole, grouped, `${whole}.00`].filter((s) => s.length >= 4);

  try {
    const t0 = Date.now();
    const res = await post({
      question:
        "What is the contract value of every maintenance plan on file for this client, and what does each service line cost?",
      clientId: target.client_id,
      employeeEmail: asker.email,
      stream: true,
    });
    if (res.status !== 200) {
      ok("the restricted asker's streamed question was answered (a refusal here would prove nothing about chunks)", false, `status=${res.status}`);
      return;
    }
    const run = await readSse(res, t0);
    // EVERY delta, including retracted ones. A retraction protects the SCREEN;
    // it does not un-send bytes, and this section is about what was sent.
    const deltas = run.events.filter((e) => e.name === "delta");
    const final = run.events.find((e) => e.name === "final");
    const errored = run.events.find((e) => e.name === "error");
    if (errored) {
      skip("the streamed redaction walk", `the run errored: ${String(errored.data?.error).slice(0, 140)}`);
      return;
    }

    // NON-VACUOUS FIRST. A question that found nothing also quotes no money.
    const conversationId = final?.data?.conversationId;
    let traceRows = [];
    if (conversationId) {
      const { data } = await sb
        .from("tool_calls")
        .select("tool_name, result_rows, result_summary")
        .eq("conversation_id", conversationId)
        .order("seq");
      traceRows = data ?? [];
    }
    ok("a tool genuinely ran and returned ROWS for this turn — otherwise 'no money in any chunk' is a vacuous pass",
      traceRows.length > 0 && traceRows.some((t) => (t.result_rows ?? 0) > 0),
      JSON.stringify(traceRows.map((t) => `${t.tool_name}:${t.result_rows}`)));
    ok("…and the trace records that field-level redaction actually RAN on what the model was handed",
      traceRows.some((t) => /money redacted/i.test(t.result_summary ?? "")),
      JSON.stringify(traceRows.map((t) => (t.result_summary ?? "").slice(0, 80))));

    // THE WALK. Every chunk, individually — never the concatenation. A figure
    // that appeared in an early delta and was somehow "corrected" later would
    // still have been delivered, and a check over the joined text could hide it.
    const offenders = [];
    for (const [i, d] of deltas.entries()) {
      const text = String(d.data.text ?? "");
      for (const needle of forbidden) if (text.includes(needle)) offenders.push(`delta#${i}:${needle}`);
    }
    ok(
      `NO INDIVIDUAL CHUNK carries the redacted figure (${forbidden.join(" / ")}) — ${deltas.length} chunk(s) walked`,
      offenders.length === 0,
      offenders.length ? offenders.join(", ") : "every chunk clean"
    );

    // AND ACROSS the chunk boundary, because a figure split as "2," + "500" is
    // absent from both halves and present on the screen.
    const joined = deltas.map((d) => String(d.data.text ?? "")).join("");
    const spanning = forbidden.filter((n) => joined.includes(n));
    ok(
      "…and it is absent from the CONCATENATION too, so it was not split across a chunk boundary",
      spanning.length === 0,
      spanning.length ? `found spanning: ${spanning.join(", ")}` : `${joined.length} streamed chars, none matching`
    );

    ok(
      "…and the authoritative `final` answer agrees with the chunks (the two cannot disagree about what was disclosed)",
      Boolean(final) && !forbidden.some((n) => String(final.data.answer).includes(n)),
      final ? `${String(final.data.answer).length} chars` : "no final event"
    );
  } catch (e) {
    ok("the restricted asker's streamed request reached the API", false, String(e));
  }
}

await sectionLive();

console.log(`\n  ${pass} passed · ${fail} failed · ${notExercised.length} not exercised\n`);
if (notExercised.length) {
  console.log("  NOT EXERCISED:");
  for (const n of notExercised) console.log(`    - ${n}`);
  console.log("");
}
console.log(
  "  WHAT THIS DOES NOT PROVE: that a person watching the page sees words appear one at a\n" +
  "  time. That is a claim about RENDERING, and no suite here can make it — sections 4 and 5\n" +
  "  prove the server emits content deltas strictly before the answer is complete, which is the\n" +
  "  necessary half and the half that regresses silently. The sufficient half was checked in a\n" +
  "  real browser against a real dev server, and is recorded in the 16.A.4 roadmap entry.\n"
);
// EXIT 0 ON NOT_EXERCISED, matching `evals/security-context.mjs`, because this
// suite runs inside `npm run gate` and CI deliberately has no credentials —
// sections 4 and 5 cannot run there and never will. The signal is not lost: the
// block above names every skipped claim and its reason, which is the whole
// point of tracking them separately from passes.
process.exitCode = fail === 0 ? 0 : 1;
console.log(fail === 0 ? "  PASS\n" : "  FAIL\n");
