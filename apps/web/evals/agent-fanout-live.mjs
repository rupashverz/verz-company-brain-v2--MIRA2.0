#!/usr/bin/env node
/**
 * §16.F.19 wiring — "agent-level fan-out, actually reachable through
 * /api/brain/ask now, not just a proven-but-unwired mechanism."
 *
 *   node evals/agent-fanout-live.mjs
 *   BRAIN_URL=http://localhost:3001 node evals/agent-fanout-live.mjs
 *       ^ points the live sections at a LOCAL dev server rather than
 *         whatever `.env.local` names — use this before the change is
 *         deployed, the same convention evals/streaming.mjs documents.
 *
 * ── WHAT THIS PROVES ─────────────────────────────────────────────────────
 *
 * 1. STRUCTURAL — route.ts, read as text (the same technique
 *    evals/streaming.mjs and evals/permission-order.mjs already use for
 *    this exact file, which cannot be imported by raw Node): the new
 *    imports exist, `produceFanoutAnswer` is a real sibling closure of
 *    `produceAnswer`, and BOTH delivery call sites (blocking and streamed)
 *    select between them via the same `answerFn` — proving there are not
 *    two different copies of "which closure answers" for the two delivery
 *    modes.
 * 2. LIVE — a genuine multi-agent question through mira-lark (the one real
 *    ROUTING door, 16.F.17) gets a combined answer: `fanoutGroupId`
 *    present, 2+ `agentKeys` named, `hasGaps: false` for a fully-reachable
 *    asker, and REAL `ai_conversations` rows — one per participating
 *    agent, correctly attributed, sharing that `fanoutGroupId` — land in
 *    the database with real, non-null cost.
 * 3. LIVE REGRESSION — a NON-spanning question through the SAME door still
 *    gets the ORIGINAL single-agent response shape (`conversationId`,
 *    never `fanoutGroupId`), and the SAME multi-agent-shaped question sent
 *    through a BOUND door (mira-api) does not fan out at all — proving
 *    `decideAgent()`'s own channel-binding priority holds: a door that
 *    names an agent is answered by that agent, full stop, regardless of
 *    what the question's own shape suggests.
 *
 * ── WHY THIS IS A SEPARATE FILE FROM evals/agent-span-detect.mjs ───────────
 *
 * That file proves the DECISION (detectAgentSpan, the genericized fanOut())
 * against fixtures and a fixture dispatcher — deliberately never touching
 * route.ts, so it stays raw-Node loadable with no live model spend for its
 * bulk of checks. This file's whole job is the WIRING: is the decision
 * actually reachable from a real request, and does a real dispatch produce
 * real, correctly-shaped rows. Every other Phase F item that reached this
 * stage (16.F.15.2, 16.F.17) got its own live door-routing proof rather
 * than folding it into the decision-function's own suite; same shape here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_PATH = path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts");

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
/**
 * 16.F.27 — a check that CANNOT run, named with its reason rather than
 * dropped. Everything about a fan-out's shape below became unreachable when
 * the agent layer was retired, and the failure mode this guards against is
 * the quiet one: a suite that silently stops testing something still prints
 * green. Counted separately from passes so it can never inflate them.
 */
const notExercised = [];
function unexercised(name, why) {
  notExercised.push(`${name} — ${why}`);
  console.log(`  ....  NOT EXERCISED  ${name} — ${why}`);
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

/** Same as evals/streaming.mjs's own — blanks comments and string literals so a regex cannot match this repo's own prose. */
function stripComments(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
    } else if (two === "/*") {
      out += "  ";
      i += 2;
      while (i < src.length && src.slice(i, i + 2) !== "*/") { out += src[i] === "\n" ? "\n" : " "; i++; }
      out += "  ";
      i += 2;
    } else if (src[i] === '"' || src[i] === "'" || src[i] === "`") {
      const q = src[i];
      out += " ";
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += " ";
      i++;
    } else {
      out += src[i];
      i++;
    }
  }
  return out;
}

console.log("\n16.F.19 wiring — AGENT-LEVEL FAN-OUT, LIVE\n");

// ═══════════════════════════════════════════════════════════════════════════
section("1. STRUCTURAL — the wiring is real, not just present");
const routeClean = stripComments(readFileSync(ROUTE_PATH, "utf8"));

ok("route.ts imports detectAgentSpan", /import\s*\{\s*detectAgentSpan\s*\}\s*from/.test(routeClean));
ok("route.ts imports fanOut and isDepartmentReachable", /import\s*\{\s*fanOut,\s*isDepartmentReachable/.test(routeClean));
ok(
  "produceFanoutAnswer is declared with the SAME signature shape as produceAnswer — (onEvent?) => Promise<AskOutcome>",
  /async function produceFanoutAnswer\(onEvent\?:\s*\(event:\s*ReasonerEvent\)\s*=>\s*void\):\s*Promise<AskOutcome>/.test(routeClean)
);
ok(
  "a span selects the fan-out closure via one ternary, not a hand-written if/else duplicated per delivery mode",
  /const answerFn\s*=\s*agentSpan\s*\?\s*produceFanoutAnswer\s*:\s*produceAnswer/.test(routeClean)
);
const answerFnCallSites = (routeClean.match(/\banswerFn\(/g) ?? []).length;
ok(
  "BOTH delivery modes (blocking and streamed) call answerFn — exactly 2 call sites, not produceAnswer called directly by either",
  answerFnCallSites === 2,
  `${answerFnCallSites} call site(s)`
);
ok(
  "span detection is gated on an UNBOUND door — a bound door's boundAgentKey short-circuits it",
  /if \(!channel\.boundAgentKey && channel\.agentDepartmentKey/.test(routeClean)
);
ok(
  "department reachability is checked via the REUSED isDepartmentReachable, not a second refusal path",
  /if \(isDepartmentReachable\(gatewaySecurity, channel\.agentDepartmentKey\)\)/.test(routeClean)
);
ok(
  "the fan-out dispatcher resolves each agent's OWN tier policy — readModelPolicy/applyModelPolicy called inside dispatchOneFanoutAgent, not once for the whole request",
  // POSITION, NOT A CHARACTER WINDOW. This was
  //   /async function dispatchOneFanoutAgent[sS]{0,2000}readModelPolicy/
  // and 16.F.25 broke it by adding per-leg tool narrowing at the top of that
  // function: the policy call was still inside the dispatcher and still
  // per-agent, and the assertion failed anyway.
  //
  // A distance is a PROXY for the thing it cares about, and the honest fix is
  // not to widen the proxy -- bumping 2000 to 3000 buys exactly one more edit
  // before the same false alarm. What it means is "between the start of the
  // dispatcher and the end of it", so it bounds on the next statement after
  // that function instead. It fails loudly if either landmark moves, rather
  // than passing on a window that merely happens to be wide enough.
  (() => {
    const start = routeClean.indexOf("async function dispatchOneFanoutAgent");
    const end = routeClean.indexOf("const reach = makeAgentReachCheck", start);
    if (start === -1 || end === -1) return false;
    return routeClean.slice(start, end).includes("readModelPolicy(policyRow)");
  })()
);
ok(
  "each participating agent's row carries fanout_group_id — the migration 0162 column, not a hand-invented one",
  /fanout_group_id:\s*conversationId/.test(routeClean)
);

// ═══════════════════════════════════════════════════════════════════════════
section("2-4. LIVE — real requests, real rows");

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();
const baseUrl = env && (process.env.BRAIN_URL || env.BRAIN_URL || env.BRAIN_BASE_URL);
const token = env?.BRAIN_SERVICE_TOKEN;

if (!env || !baseUrl || !token) {
  console.log("  SKIPPED — no BRAIN_URL/BRAIN_SERVICE_TOKEN in this environment (expected in CI / npm run gate).");
} else {
  console.log(`  ---- against ${baseUrl}`);
  const sb = v2Client(env);

  const post = (payload) =>
    fetch(`${baseUrl}/api/brain/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-service-token": token },
      body: JSON.stringify({ channel: "lark", source: "eval", employeeEmail: "rupash@verzdesign.com", ...payload }),
    });

  // ── 2. A genuine multi-SUBJECT question is answered by ONE agent ────────
  //
  // REWRITTEN 2026-08-30 (16.F.27). This section used to assert that this
  // exact question FANS OUT across three specialists. Rupash retired the
  // agent layer — *"Drop the agent layer entirely — one MIRA, specialisation
  // lives purely in tools"* — so `mira-lark` is bound again and fan-out has
  // no live door.
  //
  // The question is deliberately UNCHANGED, because it is now the strongest
  // end-to-end proof the collapse works: the same three-subject question that
  // used to become three model runs must now be answered completely in ONE,
  // by an agent holding `get_domains`, `get_hosting` and `get_ssl` together.
  // Measured like-for-like on this exact question: 23 fan-outs averaged
  // $0.1349 against 5 single-agent runs at $0.0626 -- 2.15x, and faster.
  section("2. A genuine multi-subject question through mira-lark is answered by ONE agent");
  let fanoutGroupId = null;
  let agentKeys = [];
  let erroredKeys = [];
  try {
    // A REAL, named client — the earlier "a client" (no name given) sent one
    // sub-agent into an unproductive tool-calling loop until it hit its own
    // wall-clock deadline, which is a real behaviour worth knowing about but
    // not what this section exists to prove. SNM is used throughout this
    // repo's own real investigations today for the identical reason: a real,
    // resolvable client with real data behind every one of these three lines.
    const res = await post({ question: "check SNM's domain, hosting and SSL, in general terms" });
    ok("the request succeeds", res.status === 200, `status=${res.status}`);
    const json = await res.json();
    ok(
      "the response carries conversationId, NOT fanoutGroupId — one turn, not three",
      typeof json.conversationId === "string" && !("fanoutGroupId" in json),
      JSON.stringify(Object.keys(json))
    );
    ok(
      "no agent list is returned at all — there is nothing to combine",
      json.agentKeys === undefined,
      JSON.stringify(json.agentKeys)
    );
    // THE POINT OF THE WHOLE CHANGE, asserted on the answer itself rather
    // than on plumbing: one agent holding all three tools must still cover
    // all three subjects. If MIRA answers about hosting and drops SSL, the
    // collapse traded money for completeness and this is where that shows.
    // The answer is included in the detail so a flake is diagnosable rather
    // than merely red — the 16.F.23 lesson.
    {
      const text = String(json.answer ?? "").toLowerCase();
      const covered = ["domain", "hosting", "ssl"].filter((w) => text.includes(w));
      ok(
        "ONE agent still covers all three subjects — domain, hosting and SSL in a single answer",
        covered.length === 3,
        `covered: ${covered.join(", ") || "none"} — answer: ${String(json.answer ?? "").slice(0, 220)}`
      );
    }
    // SPLIT, 2026-08-28 (16.F.23). This was one assertion on `hasGaps`, and it
    // was two claims wearing one coat. "A super_admin reaches every
    // specialist" is a PERMISSION claim and is deterministic. `hasGaps` is
    // also true when a reachable leg simply broke, which is a LIVENESS claim
    // this design never promised — the comment 30 lines below blesses a
    // `deadline:exceeded` leg as legitimate, so the same suite accepted a
    // failed leg in one assertion and failed on it in another.
    //
    // Observed: 3 failures, then 19/19 on identical code minutes later. The
    // `hosting` leg errored, and because the eval printed only 200 chars of
    // the answer, the error message — which IS in it, under
    // "### Hosting (could not answer)" — was lost. Hence the dump below.
    // ASSERT THE FIELDS EXIST FIRST. This suite runs against the DEPLOYED app,
    // so before this change shipped both checks below would read undefined,
    // fall through `?? []`, and pass on an empty array — green while testing
    // nothing, against a deployment that does not have the fields at all.
    // THE PER-LEG ASSERTIONS HAVE NO LEGS TO ASSERT ABOUT.
    //
    // `refusedKeys` / `erroredKeys` / the per-agent `### Heading` sections are
    // all properties of a COMBINED answer, and a single-agent turn produces
    // none of them. They are named here rather than deleted because the
    // mechanism is intact and one `UPDATE channels SET assistant_key = NULL`
    // brings all of it back — at which point these must come back too.
    //
    // NOT converted to `ok(... === undefined)`. Asserting the absence of a
    // field would pass just as happily against a deployment that never had
    // it, which is the exact trap the 2026-08-28 note above this block
    // describes: `?? []` made both checks green while testing nothing.
    unexercised(
      "the per-leg gap report (refusedKeys / erroredKeys) and the per-agent `### Heading` sections",
      "16.F.27 bound mira-lark to mira, so no turn fans out and there are no legs to refuse, break or head. " +
        "The combiner and its gap reporting are unchanged in lib/brain/fanout.ts and still covered by evals/fanout.mjs"
    );
    fanoutGroupId = json.fanoutGroupId;
    agentKeys = json.agentKeys ?? [];
    erroredKeys = json.erroredKeys ?? [];
  } catch (e) {
    ok("the fan-out request reached the API", false, String(e));
  }

  // The legs that actually ran. An errored leg never reached the reasoner, so
  // it has no row to find; asserting against every REQUESTED key turned a
  // provider hiccup into three failures that read like a persistence bug.
  const ranKeys = agentKeys.filter((k) => !erroredKeys.includes(k));

  if (!fanoutGroupId) {
    // Visible, not silent. Every persistence assertion below sits inside this
    // guard, so before 16.F.27 named it here the whole block simply stopped
    // running and the suite still printed green — "a green run means no leg
    // failed, not that the check is absent", which this file already says
    // about its own errored-leg check.
    unexercised(
      "the per-leg persistence assertions (one row per leg, attribution, pricing, per-leg tool grants)",
      "no fanout_group_id was returned because no turn fans out; the rows they read cannot exist"
    );
  }

  if (fanoutGroupId) {
    const { data: rows, error } = await sb
      .from("ai_conversations")
      .select("id, assistant_key, fanout_group_id, cost_usd, model_used, answer")
      .eq("fanout_group_id", fanoutGroupId);
    if (error) {
      ok("real ai_conversations rows exist for this fanout_group_id", false, error.message);
    } else {
      ok(
        // One row per leg that actually RAN. An errored leg never reaches the
        // reasoner, so it writes nothing — unlike a `deadline:exceeded` leg,
        // which does write (see the comment below: exempt from pricing, never
        // from existing). Counting against every REQUESTED key conflated the
        // two and made an outage look like a persistence bug.
        `real ai_conversations rows exist — one per leg that ran (${ranKeys.length} expected)`,
        (rows ?? []).length === ranKeys.length,
        `${(rows ?? []).length} row(s): ${(rows ?? []).map((r) => r.assistant_key).join(", ")}`
      );
      ok(
        "every row is attributed to a REAL participating agent, each exactly once",
        ranKeys.every((k) => (rows ?? []).filter((r) => r.assistant_key === k).length === 1),
        JSON.stringify((rows ?? []).map((r) => r.assistant_key))
      );
      // A leg is exempt from pricing, never from EXISTING: lib/brain/reasoners.ts's
      // `direct.run` deliberately catches a spent wall-clock budget and returns
      // model:"deadline:exceeded" with zero usage rather than throwing — "a spent
      // budget is an outcome, not a crash", in that file's own words — and
      // computeCost() (lib/brain/cost.ts) correctly reports that sentinel as
      // unpriced (it is not a real model_id). evals/reasoner-conformance.mjs
      // already asserts this exact contract for the single-agent path; 3
      // concurrent sub-calls sharing one provider's capacity makes it more
      // likely one leg meets it than a lone call would, not less legitimate.
      ok(
        "every row is either priced, or a legitimate deadline:exceeded leg (zero usage, unpriced by design)",
        (rows ?? []).every(
          (r) => (typeof r.cost_usd === "number" && r.cost_usd > 0) || r.model_used === "deadline:exceeded"
        ),
        JSON.stringify((rows ?? []).map((r) => `${r.assistant_key}:${r.model_used}:${r.cost_usd}`))
      );

      // 16.F.24 — a leg that ERRORED must also leave a row, with the
      // `leg:error` sentinel and zero usage. Only exercised when a leg
      // actually fails, which is the point: before this, that was the one
      // outcome that persisted nothing at all, so the 16.F.23 flake could not
      // be diagnosed after the fact. Conditional, not skipped — a green run
      // here means no leg failed, not that the check is absent.
      // 16.F.25 — EVERY LEG STAYED INSIDE ITS OWN TOOL GRANT.
      //
      // Until 16.F.25 a leg ran with the gateway generalist's ten tools rather
      // than its own, and the specialist boundary was held only by its system
      // prompt. Measured at the time across 68 real legs: zero violations — so
      // the gap was never exercised, and a check that only looked at behaviour
      // would have called it fine.
      //
      // This asserts the CONSEQUENCE rather than the mechanism, because the
      // mechanism is already asserted structurally by evals/permission-order.mjs
      // (deriveForAgent×2). Both are worth having: one catches the wiring being
      // removed, this catches a leg reaching past its grant for any other reason.
      {
        const { data: grants } = await sb.from("assistant_tools").select("assistant_key, tool_name, enabled");
        const permitted = new Map();
        for (const g of grants ?? []) {
          if (g.enabled === false) continue;
          if (!permitted.has(g.assistant_key)) permitted.set(g.assistant_key, new Set());
          permitted.get(g.assistant_key).add(g.tool_name);
        }
        const { data: calls } = await sb
          .from("tool_calls")
          .select("tool_name, conversation_id")
          .in("conversation_id", (rows ?? []).map((r) => r.id));
        const byConv = new Map((rows ?? []).map((r) => [r.id, r.assistant_key]));
        const outside = (calls ?? []).filter((c) => {
          const agent = byConv.get(c.conversation_id);
          const own = permitted.get(agent);
          return agent && own && !own.has(c.tool_name);
        });
        // NOT VACUOUS ONLY IF SOMETHING WAS ACTUALLY CALLED. A leg that made no
        // tool call cannot violate a grant, and reporting that as a pass is the
        // CP8 shape — an empty row corroborating nothing.
        ok(
          `every fan-out leg called only tools its own agent is granted (${(calls ?? []).length} call(s) checked)`,
          (calls ?? []).length > 0 && outside.length === 0,
          outside.length
            ? outside.map((c) => `${byConv.get(c.conversation_id)}→${c.tool_name}`).join(", ")
            : `${(calls ?? []).length} call(s); 0 outside grant` + ((calls ?? []).length ? "" : " — NO CALLS MADE, so this proves nothing")
        );
      }

      if (erroredKeys.length > 0) {
        const errorRows = (rows ?? []).filter((r) => r.model_used === "leg:error");
        ok(
          `each of the ${erroredKeys.length} failed leg(s) left a leg:error row`,
          erroredKeys.every((k) => errorRows.some((r) => r.assistant_key === k)),
          JSON.stringify(errorRows.map((r) => `${r.assistant_key}:${r.model_used}`))
        );
        ok(
          "...unpriced and zero-usage, so a failure never looks like spend",
          errorRows.every((r) => Number(r.cost_usd) === 0),
          JSON.stringify(errorRows.map((r) => r.cost_usd))
        );
      }
    }
  }

  // ── 3. A non-spanning question through the SAME door is unaffected ──────
  section("3. A non-spanning question through mira-lark is UNCHANGED — the ternary falls through");
  try {
    const res = await post({ question: "Who are you?" });
    const json = await res.json();
    ok(
      "the ordinary single-agent shape is returned — conversationId, never fanoutGroupId",
      typeof json.conversationId !== "undefined" && !("fanoutGroupId" in json),
      JSON.stringify(Object.keys(json))
    );
  } catch (e) {
    ok("the non-spanning request reached the API", false, String(e));
  }

  // ── 4. The same multi-agent question through a BOUND door does not fan out ──
  section("4. The SAME multi-agent question through a BOUND door (mira-api) does not fan out");
  try {
    const res = await fetch(`${baseUrl}/api/brain/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-brain-service-token": token },
      body: JSON.stringify({
        channel: "api",
        source: "eval",
        employeeEmail: "rupash@verzdesign.com",
        question: "check the domain, hosting and SSL for a client, in general terms",
      }),
    });
    const json = await res.json();
    ok(
      "a BOUND door answers as mira, single-agent — never fanoutGroupId, regardless of the question's own shape",
      typeof json.conversationId !== "undefined" && !("fanoutGroupId" in json),
      JSON.stringify(Object.keys(json))
    );
  } catch (e) {
    ok("the bound-door request reached the API", false, String(e));
  }
}

console.log(`\n${pass} passed, ${fail} failed\n`);
if (notExercised.length) {
  console.log("NOT EXERCISED (the mechanism is intact; no live door reaches it since 16.F.27):");
  for (const line of notExercised) console.log(`  · ${line}`);
  console.log("");
}
process.exitCode = fail === 0 ? 0 : 1;
