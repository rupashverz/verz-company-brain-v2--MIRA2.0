#!/usr/bin/env node
/**
 * §16.A.15 — "Lark streaming, by patching an interactive card."
 *
 *   node evals/lark-card-stream.mjs
 *
 * ── WHAT THIS SUITE IS ACTUALLY FOR ─────────────────────────────────────────
 *
 * The roadmap named the open question and it was not plumbing: *"437 deltas on
 * one real answer cannot become 437 card patches."* Lark publishes a hard cap —
 * **5 QPS on a single message** for `PATCH /open-apis/im/v1/messages/:id` — and
 * the failure mode of exceeding it is the worst kind available here: Lark
 * answers HTTP 200 with a non-zero body code, the patch silently does not land,
 * and the card sits frozen on "MIRA is on it..." looking exactly like a bot
 * that has stopped working. That is the 2026-08-20 incident's shape again —
 * not an error, silence.
 *
 * So the throttle is the thing under test, and it is testable BECAUSE it does
 * no I/O: `CardStreamThrottle` holds no timer, calls nothing, and takes an
 * injectable clock. A thousand fixture deltas are a synchronous loop, and the
 * assertion is a COUNT — how many calls this schedule would have made, and how
 * close together the closest two of them are.
 *
 * ── WHAT IT DELIBERATELY DOES NOT CLAIM ─────────────────────────────────────
 *
 * That a card renders correctly in the Lark client. No suite can assert that;
 * it is a claim about rendering and it was checked the only way it can be —
 * live, against ONE chat, in §5 of the report for this item. What this file
 * proves is that the schedule is bounded, that a retraction is honoured, and
 * that the answer can never be the thing a rate limiter refuses.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CARD_STREAM_DEFAULTS,
  CardStreamThrottle,
  LARK_CARD_PATCH_LIMITS,
  acknowledgementLine,
  answerCard,
  cardFitsInPatch,
  progressCard,
} from "../lib/integrations/lark-card.ts";
import { SseDecoder } from "../lib/sse-frames.ts";
import { toolLabel } from "../lib/brain/tool-labels.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.resolve(here, "..", rel), "utf8");

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

/** Blanks comments and string literals so a regex cannot match this repo's own
 *  prose describing the thing being searched for. CLAUDE.md records three
 *  separate incidents of a checker matching its own documentation; the copy
 *  here is the same one `evals/streaming.mjs` uses. */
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

/**
 * Drive a throttle over a scripted timeline and record every patch it AUTHORISED.
 *
 * The clock is injected and never advances on its own, so the schedule is
 * deterministic: the same script produces the same call count on a fast machine
 * and a slow one. `due()` is called after every event AND on a heartbeat tick,
 * because that is exactly what `streamAnswerOntoCard` does — a throttle
 * exercised only on deltas would never prove that a retraction clears during a
 * silent tool round.
 */
function replay(script, options = {}) {
  const opts = { ...options };
  let now = 0;
  const throttle = new CardStreamThrottle({ ...opts, now: () => now });
  const patches = [];
  const interval = opts.minIntervalMs ?? CARD_STREAM_DEFAULTS.minIntervalMs;

  const takeIfDue = () => {
    const frame = throttle.due();
    if (frame) patches.push({ at: now, text: frame.text, status: frame.status, n: frame.patchNumber });
  };

  let nextHeartbeat = interval;
  for (const step of script) {
    // Heartbeats between the previous event and this one.
    while (nextHeartbeat <= step.at) {
      now = nextHeartbeat;
      takeIfDue();
      nextHeartbeat += interval;
    }
    now = step.at;
    if (step.kind === "delta") throttle.delta(step.text);
    else if (step.kind === "reset") throttle.reset();
    else if (step.kind === "status") throttle.status(step.label);
    takeIfDue();
  }
  return { throttle, patches, endedAt: now };
}

/** The tightest window any two authorised patches fell into. */
function minGap(patches) {
  let min = Infinity;
  for (let i = 1; i < patches.length; i++) min = Math.min(min, patches[i].at - patches[i - 1].at);
  return patches.length < 2 ? Infinity : min;
}

/** The most patches that land inside any half-open one-second window. */
function peakPerSecond(patches) {
  let peak = 0;
  for (const p of patches) {
    const inWindow = patches.filter((q) => q.at >= p.at && q.at < p.at + 1000).length;
    peak = Math.max(peak, inWindow);
  }
  return peak;
}

console.log("\n16.A.15 — 437 DELTAS INTO A BOUNDED NUMBER OF CARD PATCHES\n");

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 1 — THE DOCUMENTED LIMIT, AND THE ARITHMETIC AGAINST IT.
 * ═════════════════════════════════════════════════════════════════════════ */
section("1. THE LIMIT — the number is Lark's, not ours, and the schedule is checked against it");

ok(
  "the per-message cap this throttle is designed to is recorded as a constant, not as prose",
  LARK_CARD_PATCH_LIMITS.perMessageQps === 5 &&
    LARK_CARD_PATCH_LIMITS.appQps === 50 &&
    LARK_CARD_PATCH_LIMITS.appPerMinute === 1000,
  "im.v1.message.patch: 5 QPS per message, 50/s and 1000/min app-wide"
);

ok(
  "the chosen interval leaves a real margin under it, and the margin is stated as a ratio",
  (() => {
    const chosenQps = 1000 / CARD_STREAM_DEFAULTS.minIntervalMs;
    return chosenQps <= LARK_CARD_PATCH_LIMITS.perMessageQps / 4;
  })(),
  `${(1000 / CARD_STREAM_DEFAULTS.minIntervalMs).toFixed(2)} QPS chosen vs ${LARK_CARD_PATCH_LIMITS.perMessageQps} permitted ` +
    `= ${(((1000 / CARD_STREAM_DEFAULTS.minIntervalMs) / LARK_CARD_PATCH_LIMITS.perMessageQps) * 100).toFixed(0)}% of the cap`
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 2 — THE ANSWER THE ROADMAP NAMED. 437 deltas, replayed.
 * ═════════════════════════════════════════════════════════════════════════ */
section("2. THE 437-DELTA ANSWER — the case the roadmap said cannot become 437 patches");

/**
 * "Tell me everything about Sree Narayana Mission" — 437 deltas, a generation
 * that ran to `PER_CALL_MS` (45s). Character density comes from the other real
 * measurement in 16.A.4: 359 chunks carrying 1,412 characters, so ~3.9 each.
 */
const SNM_DELTAS = 437;
const SNM_MS = 45_000;
const snmScript = [];
for (let i = 0; i < SNM_DELTAS; i++) {
  snmScript.push({
    at: Math.round(((i + 1) * SNM_MS) / SNM_DELTAS),
    kind: "delta",
    text: "word".slice(0, 4),
  });
}

const snm = replay(snmScript);
const snmStats = snm.throttle.stats();
const snmCalls = 1 /* the card itself */ + snmStats.patches + 1 /* the final patch */;

ok(
  "437 deltas produce a BOUNDED number of patches",
  snmStats.deltas === SNM_DELTAS && snmStats.patches <= CARD_STREAM_DEFAULTS.maxPatches,
  `${snmStats.deltas} deltas -> ${snmStats.patches} patches (ceiling ${CARD_STREAM_DEFAULTS.maxPatches})`
);

ok(
  "…and the whole answer costs a two-figure number of Lark calls, not a three-figure one",
  snmCalls < 50 && snmCalls >= 3,
  `1 send + ${snmStats.patches} patches + 1 final = ${snmCalls} calls, against ${SNM_DELTAS + 2} if every delta patched ` +
    `(${((SNM_DELTAS + 2) / snmCalls).toFixed(1)}x fewer)`
);

ok(
  "no two patches on one card ever land closer together than the chosen interval",
  minGap(snm.patches) >= CARD_STREAM_DEFAULTS.minIntervalMs,
  `closest pair ${minGap(snm.patches)}ms, floor ${CARD_STREAM_DEFAULTS.minIntervalMs}ms`
);

ok(
  "…so the observed per-message rate stays at or under 1 QPS, a fifth of what Lark permits",
  peakPerSecond(snm.patches) <= 1,
  `peak ${peakPerSecond(snm.patches)} patch(es) in any one second vs ${LARK_CARD_PATCH_LIMITS.perMessageQps} permitted`
);

ok(
  "the throttle SAYS how many it refused, so a run that starts patching 400 times is visible in the log",
  snmStats.throttled > 0 && typeof snmStats.suppressed === "number" && typeof snmStats.exhausted === "number",
  `throttled=${snmStats.throttled} suppressed=${snmStats.suppressed} exhausted=${snmStats.exhausted}`
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 3 — THE PATHOLOGICAL CASES. A burst, a silence, a retraction.
 * ═════════════════════════════════════════════════════════════════════════ */
section("3. THE CASES THAT BREAK A NAIVE THROTTLE");

{
  // 5,000 deltas inside 200ms. A per-delta or per-N-characters throttle with no
  // clock would fire hundreds of times here; this is the shape that actually
  // trips a QPS limit, because a QPS limit is about time and not about volume.
  const burst = [];
  for (let i = 0; i < 5000; i++) burst.push({ at: Math.floor(i / 25), kind: "delta", text: "xxxx" });
  const r = replay(burst);
  ok(
    "a 5,000-delta burst inside 200ms produces ONE patch — a rate limit is about time, not volume",
    r.throttle.stats().patches === 1,
    `${r.throttle.stats().patches} patch(es), ${r.throttle.stats().throttled} refused on the interval`
  );
}

{
  // THE CASE THE HEARTBEAT EXISTS FOR. The model writes a preamble, retracts it
  // (a tool round), and then produces nothing for twenty seconds. Event-driven
  // alone, the retracted preamble sits on the card for that whole tool round —
  // the screen-and-ledger disagreement `ReasonerEvent.reset` exists to prevent,
  // reintroduced in a channel that cannot repaint itself.
  const script = [
    { at: 0, kind: "delta", text: "I'll pull up everything expiring in the next 30 days — both service" },
    { at: 200, kind: "delta", text: " lines (domains, hosting, SSL, CDN) and maint" },
    { at: 1400, kind: "reset" },
    { at: 1450, kind: "status", label: toolLabel("expiring_services") },
    // …and then twenty seconds of nothing at all.
    { at: 21_000, kind: "delta", text: "Seven services expire in the next 30 days." },
  ];
  const r = replay(script);
  const afterReset = r.patches.filter((p) => p.at >= 1400 && p.at < 21_000);
  ok(
    "a retraction is repainted DURING the silent tool round, not left on the card until the answer arrives",
    afterReset.length > 0 && afterReset[0].text === "" && afterReset[0].at - 1400 <= CARD_STREAM_DEFAULTS.minIntervalMs,
    afterReset.length
      ? `cleared ${afterReset[0].at - 1400}ms after the reset, showing "${afterReset[0].status}"`
      : "the preamble was never cleared"
  );
  ok(
    "…and the preamble WAS on the card first, so the clearing is not a vacuous pass",
    r.patches.some((p) => p.at < 1400 && p.text.startsWith("I'll pull up")),
    "CP8 again: a retraction of nothing proves nothing"
  );
}

{
  // A retraction shrinks the text, so a `minChars` growth test alone would
  // refuse to repaint it — the exact bug `forced` exists to prevent.
  const r = replay([
    { at: 0, kind: "delta", text: "A".repeat(400) },
    { at: 2000, kind: "reset" },
  ]);
  const last = r.patches[r.patches.length - 1];
  ok(
    "a retraction is never suppressed for 'too little changed' even though it shrinks the text",
    last && last.text === "",
    last ? `last patch carried ${last.text.length} chars` : "no patch at all"
  );
}

{
  // The ceiling is a ceiling, and it must not be able to eat the answer.
  const script = [];
  for (let i = 0; i < 4000; i++) script.push({ at: i * 100, kind: "delta", text: "abcdefghij" });
  const r = replay(script);
  const s = r.throttle.stats();
  ok(
    "a 400-second run is stopped by the ceiling rather than patching forever",
    s.patches === CARD_STREAM_DEFAULTS.maxPatches && s.exhausted > 0,
    `${s.patches} patches, ${s.exhausted} refused after the budget ran out`
  );
  const final = r.throttle.final("The authoritative answer.");
  ok(
    "…and the FINAL patch still lands after the budget is spent — a limiter that could refuse the answer would lose answers",
    final.isFinal && final.text === "The authoritative answer." && r.throttle.stats().finalised,
    `final frame is patch #${final.patchNumber}, granted with ${s.exhausted} refusals behind it`
  );
}

{
  // The final text is the authoritative one, never the concatenation.
  const r = replay([
    { at: 0, kind: "delta", text: "half an answ" },
    { at: 1200, kind: "delta", text: "er that the server later corrected" },
  ]);
  const final = r.throttle.final("The corrected answer.");
  ok(
    "the closing frame carries the server's answer, not the deltas the card assembled",
    final.text === "The corrected answer." && r.throttle.preview() === "The corrected answer.",
    "the same rule the web client follows — deltas are a preview of a value the server already holds"
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 4 — THE CARD ITSELF, AND THE UX DECISION IT MUST NOT REVERSE.
 * ═════════════════════════════════════════════════════════════════════════ */
section("4. THE CARD — patchable at all, and never a bare spinner");

ok(
  "every card declares update_multi — without it the card can never be corrected and freezes on 'is on it...'",
  [
    progressCard({ text: "", status: null }, "MIRA"),
    progressCard({ text: "", status: "Searching client records" }, "MIRA"),
    progressCard({ text: "half an answer", status: null }, "MIRA"),
    answerCard("the answer"),
  ].every((c) => c.config.update_multi === true),
  "Lark checks it on the card being replaced AND on the replacement"
);

ok(
  "the opening card is Rupash's exact sentence — the named line, not an emoji and not a spinner",
  (() => {
    const c = progressCard({ text: "", status: null }, "MIRA");
    return JSON.stringify(c).includes("\\ud83d\\udd0e MIRA is on it...") || JSON.stringify(c).includes("🔎 MIRA is on it...");
  })(),
  acknowledgementLine("MIRA")
);

ok(
  "…and it is the SAME implementation the text acknowledgement uses, so the two cannot drift",
  (() => {
    // A CENSUS, not a spot check. stripComments blanks string literals, so the
    // sentence cannot be searched for in the cleaned source at all — instead
    // every .ts/.tsx under lib/ and app/ is scanned with COMMENT LINES dropped,
    // and the claim is that exactly one file still carries the words. Two
    // copies of Rupash's sentence is the drift already half done, and the
    // sentence is one this repo changed once by hand already.
    const roots = ["lib", "app", "components", "scripts", "evals"];
    const hits = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
          walk(p);
        } else if (/\.(ts|tsx|mjs)$/.test(entry.name)) {
          const code = fs
            .readFileSync(p, "utf8")
            .split("\n")
            .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
            .join("\n");
          // The ELLIPSIS is what makes this the sentence rather than the
          // phrase. Without it the census also catches "Nobody is on it, so no
          // capabilities change today" in the roles table and "A sign-in link
          // is on its way" on the login page — two innocent strings that would
          // have made this check fail for a reason having nothing to do with
          // MIRA, which is the "test that fails for the wrong reason" CLAUDE.md
          // calls worse than one that fails for the right one.
          if (/is on it\.\.\./.test(code)) hits.push(path.relative(path.resolve(here, ".."), p));
        }
      }
    };
    for (const r of roots) {
      const dir = path.resolve(here, "..", r);
      if (fs.existsSync(dir)) walk(dir);
    }
    const route = stripComments(read("app/api/integrations/lark/webhook/route.ts"));
    // This eval is itself allowed to name it — it is the file asserting on it.
    const others = hits.filter((h) => !h.endsWith("lark-card-stream.mjs"));
    return /acknowledgementLine\(ASSISTANT_NAME\)/.test(route) && others.length === 1;
  })(),
  "one sentence, one place, two surfaces"
);

ok(
  "no intermediate state is a bare visual — every one of them names the assistant or says what it is doing, in words",
  (() => {
    const states = [
      progressCard({ text: "", status: null }, "MIRA"),
      progressCard({ text: "", status: "Checking maintenance contracts" }, "MIRA"),
      progressCard({ text: "partial prose", status: null }, "MIRA"),
      progressCard({ text: "partial prose", status: "Reading the client's full record" }, "MIRA"),
    ];
    return states.every((c) => {
      const flat = JSON.stringify(c);
      return /MIRA is on it|Checking|Reading|still writing/.test(flat);
    });
  })(),
  "the 2026-08-17 decision was that an unexplained visual is an AMBIGUOUS acknowledgement, not a quieter one"
);

ok(
  "…and the FINISHED answer drops the label, because there is nothing left to disambiguate",
  !/is on it|still writing/.test(JSON.stringify(answerCard("Seven services expire in the next 30 days."))),
  "a label on a finished answer is noise"
);

ok(
  "an ordinary answer fits Lark's 30KB card body, and an absurd one is caught rather than refused by Lark",
  cardFitsInPatch(answerCard("A".repeat(2000))) && !cardFitsInPatch(answerCard("A".repeat(40_000))),
  `limit ${LARK_CARD_PATCH_LIMITS.maxBodyBytes} bytes, measured in UTF-8 on the serialised card`
);

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 5 — THE SSE DECODER BOTH CHANNELS NOW SHARE.
 * ═════════════════════════════════════════════════════════════════════════ */
section("5. THE DECODER — one implementation, and the TCP-split case it exists for");

{
  const d = new SseDecoder();
  const wire = 'event: delta\ndata: {"text":"hello"}\n\nevent: final\ndata: {"answer":"done"}\n\n';
  // Delivered one byte at a time, which is the worst case a network can produce
  // and the one a naive `split("\n")` gets wrong.
  const frames = [];
  for (const ch of wire) frames.push(...d.push(ch));
  ok(
    "a payload delivered one byte at a time still yields exactly two whole frames",
    frames.length === 2 && frames[0].event === "delta" && frames[1].event === "final",
    JSON.stringify(frames)
  );
  ok(
    "…and their payloads parse, which splitting on single newlines would have destroyed",
    JSON.parse(frames[0].data).text === "hello" && JSON.parse(frames[1].data).answer === "done"
  );
}

{
  const d = new SseDecoder();
  const got = d.push('event: delta\ndata: {"text":"half a fra');
  ok(
    "a frame that never got its terminator is NOT returned — a half-arrived event is not an event",
    got.length === 0 && d.pending.length > 0,
    `${d.pending.length} bytes still buffered, which is what makes 'the stream ended mid-frame' sayable`
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 6 — STRUCTURE. The fallback, and the endpoint actually called.
 * ═════════════════════════════════════════════════════════════════════════ */
section("6. STRUCTURE — a card is an optimisation on top of a reply that already works");

const larkClean = stripComments(read("lib/integrations/lark.ts"));
const streamClean = stripComments(read("lib/integrations/lark-answer-stream.ts"));
const routeClean = stripComments(read("app/api/integrations/lark/webhook/route.ts"));
const cardClean = stripComments(read("lib/integrations/lark-card.ts"));

ok(
  "the patch goes to im.v1.message.patch — NOT to messages/:id PUT, which cannot touch an interactive card",
  (() => {
    const raw = read("lib/integrations/lark.ts");
    // Anchored on the function, so a `method: "PATCH"` somewhere else in the
    // file could not satisfy this. The literals are read from the RAW source
    // because stripComments blanks them — and the line filter below is what
    // stops this matching the comment that explains the choice.
    const code = raw
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    const from = code.indexOf("async function larkPatch");
    const body = from >= 0 ? code.slice(from, from + 1200) : "";
    return (
      /method:\s*"PATCH"/.test(body) &&
      /patchInteractiveCard[\s\S]{0,600}?open-apis\/im\/v1\/messages\//.test(code) &&
      !/method:\s*"PUT"/.test(code)
    );
  })(),
  "PUT accepts text and post only; picking it is the obvious mistake"
);

ok(
  "no CardKit endpoint is reached for — the scope it needs is not on the released version",
  !/cardkit/i.test(larkClean) && !/cardkit/i.test(streamClean) && !/cardkit/i.test(routeClean),
  "cardkit:card:write is absent from MIRA 2.0's 27 released scopes; a scope granted without a release changes nothing"
);

ok(
  "sending a card returns null instead of throwing, so a missing scope degrades to the text path",
  /export async function sendInteractiveCardReply[\s\S]{0,900}?catch \(err\)[\s\S]{0,200}?return null;/.test(larkClean),
  "a card is an optimisation; an answer is not"
);

ok(
  "the route falls back to the text acknowledgement when no card came back",
  /if\s*\(messageId && chConfig\.acknowledgeReceipt && !cardMessageId\)/.test(routeClean),
  "no card id means the flow this file shipped for a year, unchanged"
);

ok(
  "…and the streamed branch posts the answer as text whenever the card did not take it",
  /if\s*\(!outcome\.deliveredOnCard\)\s*\{[\s\S]{0,220}?replyToMessage\(messageId, text, inThread\)/.test(routeClean),
  "deliveredOnCard is the only thing the caller branches on"
);

ok(
  "a failed run repaints the CARD with the apology rather than leaving it reading 'is on it...' forever",
  /patchInteractiveCard\(cardMessageId, answerCard\(sorry\)\)/.test(routeClean),
  "a frozen acknowledgement is silence wearing a working bot's clothes"
);

ok(
  "the streamed consumer goes through /api/brain/ask — it does NOT build its own security context",
  /\$\{req\.origin\}\/api\/brain\/ask/.test(read("lib/integrations/lark-answer-stream.ts")) &&
    !/buildSecurityContext/.test(streamClean) &&
    !/resolveIdentity/.test(streamClean),
  "16.F.10 collapsed four hand-written copies of that rule into one object; the fifth would be here"
);

ok(
  "two patches can never be in flight at once — an older frame landing second would put retracted text back",
  /if\s*\(!cardAlive \|\| flushing\)\s*return;/.test(streamClean) && /flushing = true;/.test(streamClean),
  "the heartbeat can fire during an awaited patch"
);

ok(
  "the card is abandoned after a run of failures rather than burning the function's remaining time",
  /MAX_CONSECUTIVE_PATCH_FAILURES/.test(streamClean) && /cardAlive = false;/.test(streamClean),
  "once the card is unreachable the answer still has to be delivered, and that needs time left"
);

ok(
  "a stream that ends with no terminal event is a FAILURE, never a silently truncated answer",
  (() => {
    // The exit AFTER the read loop must be a `failed` outcome, and it must not
    // be reachable while a terminal event was seen. Anchored on the order of
    // three things rather than on any one literal.
    const loopEnd = streamClean.indexOf("if (terminal) return terminal;");
    const tail = loopEnd > 0 ? streamClean.slice(loopEnd) : "";
    return (
      loopEnd > 0 &&
      /detail: sse\.pending/.test(tail) &&
      /deliveredOnCard: false/.test(tail) &&
      !/kind:\s*\n?\s*answered/.test(tail)
    );
  })(),
  "on a card a truncated preview would sit there permanently, looking like the answer"
);

ok(
  "the throttle does no I/O — it is a schedule, which is why this whole file needs no network",
  !/fetch\(/.test(cardClean) && !/await /.test(cardClean) && !/import /.test(cardClean),
  "no imports, no awaits, no fetch in lib/integrations/lark-card.ts"
);

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
