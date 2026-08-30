#!/usr/bin/env node
/**
 * 16.A.7 — PRE-EMPTIVE FIRST LOOKUP. Proves three things:
 *
 *   node evals/prefetch.mjs
 *
 *   (a) the prefetch never blocks or changes classification's own timing
 *   (b) a wrong/no-match prefetch degrades to exactly today's behaviour, with
 *       no correctness change — never a crash, never a stale/wrong result
 *   (c) tracing correctly attributes a prefetch-served answer
 *
 * ── WHY THIS IS TWO KINDS OF CHECK IN ONE FILE ──────────────────────────────
 *
 * `lib/brain/prefetch.ts` and `lib/brain/prefetch-candidates.ts` are
 * dependency-free on purpose (see their own headers) precisely so they can be
 * imported HERE, directly, by raw Node — proving (a) and most of (b) by
 * actually running the code, not by reading it.
 *
 * `tools.ts`, `reasoner.ts` and `route.ts` are NOT raw-Node-loadable — checked
 * empirically before writing this suite: asking Node's ESM loader for
 * tools.ts directly fails with "Cannot find package '@/lib'", because it
 * imports `@/lib/brain/client360` and friends and Node does not read
 * tsconfig path aliases — the same class of failure CLAUDE.md's MODEL
 * ORCHESTRATION section records for lib/brain/llm/. (Deliberately described
 * in prose rather than shown as the literal dynamic-import call that proved
 * it — check-eval-imports.mjs scans every eval's TEXT for that exact call
 * shape to build its import graph and does not strip comments first, so
 * quoting the real diagnostic verbatim here made THIS file misreport a
 * dependency on tools.ts that only ever existed inside an English sentence —
 * found by hitting it, not by anticipating it.) So the
 * wiring THROUGH those three files — the gate, the cache-check placement
 * inside search_clients, the trace attribution — is proved the way
 * evals/permission-order.mjs already proves comparable structural facts about
 * this exact route: by reading the real source text and asserting its shape,
 * not by re-implementing the logic here as a second copy that could drift
 * from what actually ships.
 *
 * ── THE ONE MEASURED FACT THIS SUITE IS BUILT AROUND ────────────────────────
 *
 * Checked against 400 real search_clients/find_client tool_calls rows, joined
 * back to the question that produced them: the model's own query equalled the
 * raw question 0/398 times, and was a strict SUBSTRING of it 377/398 times
 * (94.7%). `search_clients` matches with `column ILIKE '%query%'`, so handing
 * it the raw question is asking whether a six-word company name contains an
 * entire sentence — structurally impossible. That is why prefetch-candidates.ts
 * extracts domain/email-shaped tokens rather than firing the sentence
 * verbatim, and section 2 below proves that extraction against real question
 * shapes (genericised, not real client data) rather than asserting it works.
 */
import {
  firePrefetch,
  consumePrefetch,
  clearPrefetch,
  _debugStoreSize,
  MAX_AGE_MS,
} from "../lib/brain/prefetch.ts";
import {
  stripToBareDomain,
  findDomainCandidates,
  findEmailCandidates,
  buildPrefetchCandidates,
} from "../lib/brain/prefetch-candidates.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Comment/string stripping so a call name mentioned in PROSE ("placed BEFORE
// routeQuestion()...") can never be mistaken for the call itself. Copied
// verbatim from evals/permission-order.mjs rather than imported — it is a
// small, self-contained character-by-character scanner (that file's own
// comment notes it is "the same shape check-eval-imports.mjs uses"), and this
// suite already avoids importing anything with a `@/` alias in it, which
// permission-order.mjs itself does not guarantee to stay free of.
function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && d === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += "  ";
      i += 2;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += " ";
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += " ";
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

let passed = 0;
let failed = 0;
let notExercised = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function skip(name, why) {
  notExercised++;
  console.log("  ----  " + name + " — NOT EXERCISED: " + why);
}
function section(t) {
  console.log("\n" + t);
}

// A rejected prefetch runner must never produce a real unhandled rejection —
// this is the strongest form of "safety property 2" from prefetch.ts's own
// header: not merely that consumePrefetch resolves cleanly, but that nothing
// downstream of firePrefetch's internal .then() chain ever escapes as an
// actual process-level unhandled rejection. Recorded across the WHOLE run.
let sawUnhandledRejection = null;
process.on("unhandledRejection", (err) => {
  sawUnhandledRejection = err;
});

/* ═══════════════════════════════════════════════════════════════════════════
 * 1. lib/brain/prefetch.ts — THE CACHE, run for real
 * ═══════════════════════════════════════════════════════════════════════════ */
async function phaseCache() {
  section("1. THE CACHE — fire-and-forget, exact-match, degrade-on-miss (run for real, not read)");

  // (a) NEVER BLOCKS THE CALLER.
  {
    let runnerResolved = false;
    const runner = () =>
      new Promise((res) =>
        setTimeout(() => {
          runnerResolved = true;
          res({ matches: [{ id: "c1", name: "Acme Trading" }] });
        }, 60)
      );
    const t0 = Date.now();
    firePrefetch("conv-block-check", "acme trading", runner);
    const elapsed = Date.now() - t0;
    check(
      "firePrefetch returns before its runner settles — the caller is never held up",
      elapsed < 20 && runnerResolved === false,
      `firePrefetch() itself took ${elapsed}ms; runner had ${runnerResolved ? "already" : "NOT yet"} resolved`
    );
    await new Promise((res) => setTimeout(res, 100));
    const hit = await consumePrefetch("conv-block-check", "acme trading");
    check(
      "…and the result is still there once the runner actually finishes",
      hit.hit === true && hit.result?.matches?.[0]?.id === "c1",
      JSON.stringify(hit)
    );
  }

  // (b) NAMESPACED — two different conversations can never collide, even on
  // the identical query text (safety property 4).
  {
    firePrefetch("conv-A", "kumon.com.sg", () => Promise.resolve({ owner: "A" }));
    firePrefetch("conv-B", "kumon.com.sg", () => Promise.resolve({ owner: "B" }));
    const a = await consumePrefetch("conv-A", "kumon.com.sg");
    const b = await consumePrefetch("conv-B", "kumon.com.sg");
    const cross = await consumePrefetch("conv-C-never-fired", "kumon.com.sg");
    check(
      "identical query text in two different conversations never cross-contaminates",
      a.result?.owner === "A" && b.result?.owner === "B",
      `conv-A got ${JSON.stringify(a.result)}, conv-B got ${JSON.stringify(b.result)}`
    );
    check(
      "a conversation that never fired a prefetch sees a clean miss, not another conversation's data",
      cross.hit === false,
      JSON.stringify(cross)
    );
  }

  // (c) A MISS ON QUERY TEXT DEGRADES SAFELY — this is the common case per
  // this suite's own measured header: 94.7% of real calls will miss.
  {
    firePrefetch("conv-miss", "beautylanguage.com", () => Promise.resolve({ matches: ["wrong"] }));
    const miss = await consumePrefetch("conv-miss", "an entirely different query the model actually asked for");
    check(
      "a non-matching query is a clean miss — never the wrong client's data",
      miss.hit === false,
      JSON.stringify(miss)
    );
  }

  // (d) NORMALISED EXACT MATCH — case and surrounding whitespace do not
  // create a false miss (the model may return the candidate with different
  // casing than the extractor found it in).
  {
    firePrefetch("conv-norm", "  Kumon.com.SG  ", () => Promise.resolve({ ok: true }));
    const hit = await consumePrefetch("conv-norm", "kumon.com.sg");
    check(
      "trim+lowercase normalisation matches the model's own casing of the same candidate",
      hit.hit === true,
      JSON.stringify(hit)
    );
  }

  // (e) A REJECTED RUNNER DEGRADES TO A CLEAN MISS, NEVER THROWS, NEVER LEAKS
  // AN UNHANDLED REJECTION — the strongest form of "wrong guess costs nothing
  // but a wasted query".
  {
    firePrefetch("conv-reject", "will fail", () => Promise.reject(new Error("simulated Postgres error")));
    let threw = false;
    let result;
    try {
      result = await consumePrefetch("conv-reject", "will fail");
    } catch {
      threw = true;
    }
    check(
      "a runner that rejects is consumed as hit:false, never re-thrown to the caller",
      !threw && result?.hit === false,
      `threw=${threw} result=${JSON.stringify(result)}`
    );
  }

  // (f) BLANK KEYS ARE REFUSED, NOT SILENTLY NAMESPACED UNDER "" ------------
  {
    const before = _debugStoreSize();
    firePrefetch("", "something", () => Promise.resolve(1));
    firePrefetch("conv-blank-query", "   ", () => Promise.resolve(1));
    const after = _debugStoreSize();
    check(
      "a blank conversationId or blank query is refused outright, not stored under an empty key",
      after === before,
      `store size before=${before} after=${after}`
    );
    const missNullConv = await consumePrefetch(null, "something");
    const missUndefinedConv = await consumePrefetch(undefined, "something");
    check(
      "consumePrefetch(null | undefined, …) misses safely rather than throwing",
      missNullConv.hit === false && missUndefinedConv.hit === false,
      `${JSON.stringify(missNullConv)} / ${JSON.stringify(missUndefinedConv)}`
    );
  }

  // (g) clearPrefetch ACTUALLY SHRINKS THE STORE, scoped to one conversation.
  {
    firePrefetch("conv-clear", "x", () => Promise.resolve(1));
    firePrefetch("conv-clear", "y", () => Promise.resolve(2));
    firePrefetch("conv-keep", "z", () => Promise.resolve(3));
    const before = _debugStoreSize();
    clearPrefetch("conv-clear");
    const after = _debugStoreSize();
    const keptStillThere = await consumePrefetch("conv-keep", "z");
    check(
      "clearPrefetch drops exactly the entries for its own conversationId",
      after === before - 2,
      `before=${before} after=${after} (expected -2)`
    );
    check(
      "…and leaves a different conversation's entry untouched",
      keptStillThere.hit === true,
      JSON.stringify(keptStillThere)
    );
  }

  // (h) MAX_AGE_MS is a sane, bounded backstop — a positive number well under
  // an hour. The exact boundary is not timed here (it would need a 2-minute
  // sleep for a property that is about resilience to a crashed request, not
  // about correctness of a served answer); this checks the constant exists
  // and is sane rather than asserting a number nobody would notice change.
  check(
    "MAX_AGE_MS is a small positive bound, not accidentally unlimited",
    typeof MAX_AGE_MS === "number" && MAX_AGE_MS > 0 && MAX_AGE_MS <= 10 * 60_000,
    `MAX_AGE_MS=${MAX_AGE_MS}`
  );

  await new Promise((res) => setTimeout(res, 10));
  check(
    "no rejected prefetch ever became a real unhandled process rejection, across this whole phase",
    sawUnhandledRejection === null,
    sawUnhandledRejection ? String(sawUnhandledRejection) : ""
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 2. lib/brain/prefetch-candidates.ts — WHAT GETS FIRED, against real shapes
 * ═══════════════════════════════════════════════════════════════════════════ */
function phaseCandidates() {
  section("2. CANDIDATE EXTRACTION — proven against the measured real question shapes (client names genericised)");

  check(
    "stripToBareDomain matches search_clients' own whole-string chain exactly (protocol + www + trailing slash)",
    stripToBareDomain("HTTPS://WWW.Example-Client.COM/some/path?x=1") === "example-client.com",
    stripToBareDomain("HTTPS://WWW.Example-Client.COM/some/path?x=1")
  );

  // Real shape #1 (genericised): "What is the domain expiry for kumon.com.sg?"
  {
    const found = findDomainCandidates("What is the domain expiry for example-client.com.sg?");
    check(
      "a domain embedded in a sentence is found — the case a whole-string check cannot handle",
      found.includes("example-client.com.sg"),
      JSON.stringify(found)
    );
  }

  // Real shape #2 (genericised): "contact person of [pactrims.org](http://pactrims.org/)?" — a
  // markdown-wrapped link where the bare and protocol forms both appear.
  {
    const found = findDomainCandidates("contact person of [example.org](http://example.org/)?");
    check(
      "a markdown-linked domain (bare form + protocol form in the same sentence) collapses to ONE candidate, not two",
      found.length === 1 && found[0] === "example.org",
      JSON.stringify(found)
    );
  }

  // Real shape #3 (genericised): "@merakiacademy.sg" with no local part still
  // yields a usable domain candidate — matching the observed real model
  // behaviour of extracting the bare domain in this exact case.
  {
    const found = findDomainCandidates("I got an email from someone @example-client.sg but I don't know their name");
    check(
      "a bare @domain mention (no local part) still yields the domain as a candidate",
      found.includes("example-client.sg"),
      JSON.stringify(found)
    );
  }

  // A real email, local part and all.
  {
    const found = findEmailCandidates("Who is jane@example-client.com and what does she work on?");
    check(
      "a full email address embedded in a sentence is found",
      found.includes("jane@example-client.com"),
      JSON.stringify(found)
    );
  }

  // Harmless-by-design false positive: something dotted-and-alphanumeric that
  // is not a domain (a roadmap id). Documented as accepted rather than
  // guarded against — see prefetch-candidates.ts's header: a bad candidate
  // only ever wastes one concurrent query, so there is no correctness reason
  // to special-case it, and this suite records the current behaviour rather
  // than silently depending on it.
  {
    const found = findDomainCandidates("See item 16.A.7 for details");
    console.log(
      `  note  "16.A.7" ${found.includes("16.a.7") ? "IS" : "is NOT"} extracted as a domain-shaped token — ` +
        `either is safe (worst case: one wasted concurrent query), not asserted either way`
    );
  }

  // THE SCOPE DECISION, MADE VISIBLE IN THE CODE'S OWN BEHAVIOUR — not merely
  // asserted in a comment. Most real questions name a bare company/contact,
  // not a domain or email, and this suite's own header states that subset is
  // NOT extracted (would need NLP or a fragile phrase-stripper, both
  // explicitly out of scope). Proving it degrades correctly, not silently:
  {
    const candidates = buildPrefetchCandidates("Who is our contact at Tan Wei Auto's?");
    check(
      "a bare-company-name question (no domain/email) yields exactly the raw question as its only candidate",
      candidates.length === 1 && candidates[0] === "Who is our contact at Tan Wei Auto's?",
      JSON.stringify(candidates)
    );
    // And the measured fact this suite's header opens with: the model's real
    // query for this exact real question was "Tan Wei Auto" — which this
    // candidate list does NOT contain, so consumePrefetch will correctly
    // miss for it. Asserted directly, not left implicit:
    check(
      "…and that sole candidate is NOT what the model actually asks for (measured: it asks for \"Tan Wei Auto\") — a safe, honest miss",
      !candidates.includes("Tan Wei Auto"),
      JSON.stringify(candidates)
    );
  }

  // Priority order and the cap: domains before emails before the raw
  // fallback, deduped, capped at 3 total so one speculative guess cannot
  // create unbounded concurrent Postgres load.
  {
    const busy =
      "Contact jane@example.com about example-one.com and example-two.com and example-three.com please";
    const candidates = buildPrefetchCandidates(busy, 3);
    check(
      "the candidate list is capped even when a question offers several signals",
      candidates.length <= 3,
      JSON.stringify(candidates)
    );
    // NOT "the first domain token wins" — a real email's own domain half
    // (jane@example.com -> example.com) is itself a valid domain-shaped
    // token and findDomainCandidates correctly finds it too, ahead of a
    // later-mentioned unrelated domain. Both are safe, harmless extra
    // guesses (capped, deduped) — the property worth guaranteeing is the
    // CATEGORY order: every domain-shaped candidate is offered before the
    // full-email candidate, never after, so a domain hit (the more common
    // real signal, per this file's own measured header) is never starved by
    // an email one sharing the same 3-slot cap.
    const emailIdx = candidates.indexOf("jane@example.com");
    const domainIdxs = candidates.map((c, i) => (c.includes("@") ? -1 : i)).filter((i) => i >= 0);
    check(
      "every domain-shaped candidate is ordered ahead of the full-email candidate (category order, not text order)",
      emailIdx === -1 || domainIdxs.every((i) => i < emailIdx),
      JSON.stringify(candidates)
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 3. STATIC — the wiring through tools.ts / reasoner.ts / route.ts, proved by
 * reading the real source (they are not raw-Node-loadable — see this file's
 * header — the same reason evals/permission-order.mjs proves comparable
 * facts about this exact route by reading source text rather than importing).
 * ═══════════════════════════════════════════════════════════════════════════ */
function phaseStatic() {
  section("3. STATIC — the wiring through route.ts / tools.ts / reasoner.ts (source-shape, not re-executed)");

  const ROUTE_PATH = path.join(__dirname, "../app/api/brain/ask/route.ts");
  const TOOLS_PATH = path.join(__dirname, "../lib/brain/tools.ts");
  const REASONER_PATH = path.join(__dirname, "../lib/brain/reasoner.ts");

  const routeRaw = readFileSync(ROUTE_PATH, "utf8");
  const toolsRaw = readFileSync(TOOLS_PATH, "utf8");
  const reasonerRaw = readFileSync(REASONER_PATH, "utf8");
  // CLEAN, not raw, for every regex below — this file's own comments and this
  // eval's own doc-comments both describe the wiring in prose using the exact
  // function names being searched for ("placed BEFORE routeQuestion()..."),
  // and the first version of this suite matched one of those descriptions
  // instead of the real call, at char 31642 vs the real call at 34264. A
  // structural check that reads its own explanatory comment as the thing
  // being explained is the same failure class CLAUDE.md records for the
  // mention-gate eval matching v1 MIRA's stale open_id: right query, wrong
  // target, and it fails for a reason that has nothing to do with the claim.
  const routeClean = stripComments(routeRaw);
  const toolsClean = stripComments(toolsRaw);
  const reasonerClean = stripComments(reasonerRaw);

  // (a) NEVER AWAITED — the whole point is that it does not block the request.
  const fireCallMatch = routeClean.match(/firePrefetchForQuestion\(/);
  check("route.ts calls firePrefetchForQuestion(…) at all", Boolean(fireCallMatch), "call site not found");
  if (fireCallMatch) {
    const before = routeClean.slice(Math.max(0, fireCallMatch.index - 30), fireCallMatch.index);
    check(
      "…and it is NOT awaited — confirms (a): it cannot block anything that runs after it on the same tick",
      !/await\s*$/.test(before),
      JSON.stringify(before)
    );

    // (b) FIRED BEFORE routeQuestion() — the classification call it must run
    // concurrently WITH, not queue behind.
    const routeQuestionMatch = routeClean.match(/routeQuestion\(/);
    check(
      "firePrefetchForQuestion(…) appears BEFORE routeQuestion(…) in source order — fired to race classification, not to follow it",
      Boolean(routeQuestionMatch) && fireCallMatch.index < routeQuestionMatch.index,
      routeQuestionMatch
        ? `firePrefetchForQuestion at route.ts:${lineOf(routeRaw, fireCallMatch.index)}, routeQuestion at route.ts:${lineOf(routeRaw, routeQuestionMatch.index)}`
        : "routeQuestion( not found at all"
    );

    // (c) GATED ON THE SAME TOOL SET THE MODEL ITSELF WILL BE OFFERED — not a
    // separate, looser check. Pull the full call's argument text (balanced
    // parens) and look for `tools` as its own token.
    let depth = 0;
    let end = fireCallMatch.index;
    for (let i = fireCallMatch.index; i < routeClean.length; i++) {
      if (routeClean[i] === "(") depth++;
      if (routeClean[i] === ")") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const callText = routeClean.slice(fireCallMatch.index, end + 1);
    // ── 16.F.10 (wave 19) — THIS CALL WAS THE ITEM'S OWN WORKED EXAMPLE ──────
    //
    // Until 2026-08-25 this read:
    //
    //     firePrefetchForQuestion(conversationId, supabase, body.question,
    //                             identity.isServiceCaller ? undefined : identity.capabilities,
    //                             tools)
    //
    // FIVE positional parameters whose LAST TWO were both `Set<string> |
    // undefined` — so `(…, tools, capabilities)` compiled cleanly and gated on
    // the wrong thing at both ends. 16.F.10's roadmap text describes exactly
    // that hazard and attributes it to `answerQuestion`'s "seven positional
    // parameters", which §15.3.1 had already fixed on 2026-08-24. THIS was
    // where it actually still lived.
    //
    // The two checks below therefore became one: there is a single argument,
    // and it is the same object the model's own tool calls are gated by.
    check(
      "16.F.10: the prefetch is gated by the gateway's ONE security context — not by two adjacent, identically-typed, swappable Sets",
      /,\s*security\s*\)/.test(callText.replace(/\s+/g, " ")),
      callText.replace(/\s+/g, " ")
    );
    check(
      "…and `security` is the identical object direct.run() is handed, so the speculative call cannot be gated more loosely than a live one",
      /direct\.run\(\{[\s\S]{0,600}?\n\s*security,/.test(routeClean),
      "direct.run({ … security, … }) not found — the prefetch and the model would be reading different rights"
    );
    // The gate INSIDE tools.ts reads that object rather than a parameter of
    // its own. Asserted here because the call site above proves only what was
    // passed, not what the callee does with it.
    check(
      "…and firePrefetchForQuestion itself reads `security.allowedTools` / `security.capabilities`, with no parameter of its own to disagree with them",
      /const allowedTools = security\.allowedTools;/.test(toolsClean) &&
        /executeBrainTool\(supabase, "search_clients", \{ query: candidate \}, security\.capabilities\)/.test(toolsRaw),
      "tools.ts's prefetch helper is not reading the context it was handed"
    );
  }

  // (d) INSIDE tools.ts — the cache check in search_clients's case runs
  // BEFORE any `.from(` in the same block, so a hit genuinely skips the
  // Postgres work rather than merely running alongside it.
  //
  // NOTE ON RAW vs CLEAN, HALFWAY THROUGH THIS FILE: `case "search_clients":`
  // is itself a STRING LITERAL, and stripComments blanks string CONTENTS the
  // same way it blanks comments — correct for matching a comment mentioning a
  // call in prose, wrong for matching a switch label or a template literal's
  // own text, both of which this section needs. So boundaries are found in
  // RAW text (a case label is distinctive enough that a comment echoing it
  // verbatim is unlikely), and only the CONTENT between two found boundaries
  // is re-cleaned before searching it for a call name.
  {
    const caseStart = toolsRaw.indexOf('case "search_clients":');
    check('tools.ts has a case "search_clients": block', caseStart >= 0, "not found");
    if (caseStart >= 0) {
      const nextCase = toolsRaw.indexOf('\n    case "', caseStart + 10);
      const blockClean = stripComments(toolsRaw.slice(caseStart, nextCase > 0 ? nextCase : caseStart + 4000));
      const consumeAt = blockClean.indexOf("consumePrefetch(");
      const firstFromAt = blockClean.indexOf(".from(");
      check(
        "consumePrefetch(...) is checked BEFORE the first .from(...) query in search_clients's case body",
        consumeAt >= 0 && (firstFromAt < 0 || consumeAt < firstFromAt),
        `consumePrefetch at offset ${consumeAt}, first .from( at offset ${firstFromAt}`
      );
      check(
        "a prefetch hit RETURNS immediately (does not fall through into the live queries)",
        /prefetched\.hit\)\s*\{[^}]*return\s+prefetched\.result/.test(blockClean),
        "return prefetched.result not found guarded by prefetched.hit"
      );
    }
  }

  // (e) find_client FORWARDS requestContext into its recursive search_clients
  // call — the common path (tools.ts's own description: "PREFER THIS when a
  // question names one client") must benefit too, not just a direct
  // search_clients call. Boundaries in RAW (see note above); `"search_clients"`
  // itself must be searched in RAW too, for the same string-literal reason.
  {
    const caseStart = toolsRaw.indexOf('case "find_client":');
    const nextCase = toolsRaw.indexOf('\n    case "', caseStart + 10);
    const blockRaw = toolsRaw.slice(caseStart, nextCase > 0 ? nextCase : caseStart + 2000);
    check(
      'find_client\'s recursive executeBrainTool(supabase, "search_clients", …) call forwards requestContext',
      caseStart >= 0 && /"search_clients"[\s\S]*?requestContext/.test(blockRaw),
      caseStart < 0 ? "case block not found" : "requestContext not found after the recursive search_clients call"
    );
  }

  // (f) TRACING — reasoner.ts must be able to say a call was served from the
  // prefetch, using the SAME resultSummary bracketed-marker shape this file
  // already uses for money redaction ("[money redacted]"), not a silent drop.
  // The tag itself lives inside a template literal, so — same reason as (d)/(e)
  // above — this has to search RAW, not CLEAN: stripComments blanks a
  // template literal's own text along with genuine comments, and the literal
  // text `[prefetch]` is exactly what is being proved present here.
  {
    // UPDATED 2026-08-29. This asserted the literal `telemetry:
    // prefetchTelemetry` inside the executeBrainTool call. The call moved into
    // a pre-pass that dispatches a whole round's tools together, so the object
    // is now built there and looked up in the loop by call id.
    //
    // **THE PROPERTY IS UNCHANGED AND IS WHAT IS NOW ASSERTED**: a slot PER
    // CALL, never one shared across the round. `find_client` recurses into
    // `search_clients`, so a shared object would report a nested prefetch hit
    // against whichever sibling call happened to read it — which is exactly
    // the confusion the per-call slot exists to prevent, and it matters more
    // now that a round can hold six calls instead of one.
    const buildsSlotPerCall =
      /const telemetry: \{ prefetchServed\?: boolean \} = \{\};/.test(reasonerClean) &&
      /telemetryByCall\.set\(call\.id, telemetry\)/.test(reasonerClean);
    const passesSlot = /telemetry,?\s*\}\)/.test(reasonerClean) || /telemetry:\s*\w+/.test(reasonerClean);
    const readsSlotByCall = /telemetryByCall\.get\(call\.id\)/.test(reasonerClean);
    const hasSummaryTag = /prefetchTelemetry\.prefetchServed\s*\?\s*`\$\{summary\}\s*\[prefetch\]`/.test(reasonerRaw);
    check(
      "reasoner.ts builds a telemetry slot PER CALL and threads it into executeBrainTool(...)",
      buildsSlotPerCall && passesSlot,
      buildsSlotPerCall ? "" : "no per-call telemetry object found in the dispatch pre-pass"
    );
    check(
      "…and the loop reads back THAT call's slot, not a shared one",
      readsSlotByCall,
      "telemetryByCall.get(call.id) not found — a shared slot would misattribute a prefetch hit"
    );
    check(
      "…and tags resultSummary with a bracketed [prefetch] marker when it was actually served from one — same shape as [money redacted]",
      hasSummaryTag,
      "the conditional resultSummary tag was not found in the expected shape"
    );
  }

  // (g) CLEANUP REACHES BOTH THE SUCCESS PATH AND THE REASONER'S OWN CATCH —
  // the two realistic exits after a prefetch has fired (a platform-level kill
  // is the third, and prefetch.ts's own MAX_AGE_MS sweep is what bounds that
  // one instead, since nothing runs in this function at all when that happens).
  {
    const clearCalls = [...routeClean.matchAll(/clearPrefetch\(conversationId\)/g)];
    check(
      "clearPrefetch(conversationId) is called on at least two exit paths (success + the reasoner's catch)",
      clearCalls.length >= 2,
      `found ${clearCalls.length} call site(s)`
    );
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
 * 4. PROVE THE STATIC CHECKS HAVE TEETH — a corrupted call order must be
 * caught, not just the real one confirmed. Same discipline as
 * evals/permission-order.mjs section 7.
 * ═══════════════════════════════════════════════════════════════════════════ */
function phaseProveTeeth() {
  section("4. PROVE THE CHECKER HAS TEETH — a swapped order must be caught (always runs)");

  const fake = "firePrefetchForQuestion(a, b, c, d, e);\nconst x = await routeQuestion(q);";
  const fireIdx = fake.indexOf("firePrefetchForQuestion(");
  const routeIdx = fake.indexOf("routeQuestion(");
  check(
    "control: the ordering check passes on a correctly-ordered fragment",
    fireIdx < routeIdx,
    `fire=${fireIdx} route=${routeIdx}`
  );

  const corrupted = "const x = await routeQuestion(q);\nfirePrefetchForQuestion(a, b, c, d, e);";
  const fireIdx2 = corrupted.indexOf("firePrefetchForQuestion(");
  const routeIdx2 = corrupted.indexOf("routeQuestion(");
  check(
    "…and the SAME check correctly FAILS on a fragment where the order was swapped",
    !(fireIdx2 < routeIdx2),
    `fire=${fireIdx2} route=${routeIdx2} (a real regression here would pass this check by accident if it read false)`
  );

  const awaited = "const x = await firePrefetchForQuestion(a, b, c, d, e);";
  const m = awaited.match(/firePrefetchForQuestion\(/);
  const beforeAwaited = awaited.slice(Math.max(0, m.index - 30), m.index);
  check(
    "…and the not-awaited check correctly FAILS when the call IS awaited",
    /await\s*$/.test(beforeAwaited),
    JSON.stringify(beforeAwaited)
  );
}

async function main() {
  console.log("\n16.A.7 — PRE-EMPTIVE FIRST LOOKUP");

  await phaseCache();
  phaseCandidates();
  phaseStatic();
  phaseProveTeeth();

  console.log(`\n  ${passed} passed · ${failed} failed · ${notExercised} not exercised\n`);

  if (failed > 0) {
    console.log("  FAIL\n");
    process.exit(1);
  }
  if (notExercised > 0) {
    console.log("  NOT_EXERCISED\n");
    process.exit(2);
  }
  console.log("  PASS\n");
}

await main();
