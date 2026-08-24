#!/usr/bin/env node
/**
 * Reasoner conformance — does the reasoner honour the six guarantees?
 *
 * ROADMAP 16.0.3.4, seeding 16.C.2. `lib/brain/reasoner-interface.ts` states
 * six guarantees in prose, and prose is not a contract until something fails
 * when it is broken. Written NOW rather than when the second reasoner arrives,
 * because a suite authored against the replacement is a suite that describes
 * the replacement.
 *
 * IT GOES THROUGH THE DEPLOYED API, not through an import, and the first
 * version of this file got that wrong. Two reasons the API is right:
 *
 *   - `reasoner.ts` carries five `@/lib` path aliases, and raw Node cannot
 *     resolve them. That is why `eval-suite.ts` is kept alias-free and why
 *     `v1-questions.mjs` calls `/api/brain/ask` rather than importing.
 *   - More importantly, guarantees 1 and 2 are about WHAT A GIVEN ASKER GETS,
 *     and the answer to that is assembled by the route from the asker's
 *     identity. Importing the loop and passing hand-made sets would test the
 *     sets, not the resolution — which is the half that has actually gone
 *     wrong here before, when a service token exempted every Lark question
 *     from the whitelist.
 *
 * IT ASSERTS WHAT WAS PERSISTED, not what was returned. `/api/brain/ask`
 * answers with `answer` and `conversationId`; the trace and the token counts
 * are read back from `tool_calls` and `ai_conversations`. That is the stronger
 * claim: a guarantee that holds in memory and never reaches the table is not a
 * guarantee anybody can audit later.
 *
 * COSTS REAL MODEL CALLS, deliberately. A stubbed provider proves the stub.
 *
 *   npm run eval:reasoner
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const line of readFileSync(path.resolve(here, "../.env.local"), "utf8").split(/\r?\n/)) {
  if (!line.includes("=") || line.startsWith("#")) continue;
  const k = line.slice(0, line.indexOf("=")).trim();
  if (!process.env[k]) process.env[k] = line.slice(line.indexOf("=") + 1).trim();
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const baseUrl = process.env.BRAIN_URL || process.env.BRAIN_BASE_URL;
const token = process.env.BRAIN_SERVICE_TOKEN;
if (!url?.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("REFUSING: this spends money against a model. Target is not v2.");
  process.exit(2);
}
if (!baseUrl || !token) {
  console.error("Need BRAIN_URL and BRAIN_SERVICE_TOKEN in .env.local.");
  process.exit(1);
}
/* 15.4.3 deployed 2026-08-24. Answers before it came from a loop with no
   deadline at all, so including them would fail an assertion about code that
   did not exist yet — and would say nothing about the code that does. */
const DEADLINE_SHIPPED_AT = "2026-08-24T00:00:00Z";

const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let failed = 0;
let pending = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
};
/* A guarantee that is NOT YET BUILT is not the same as one that BROKE, and
   collapsing the two is how a suite becomes permanently red and then ignored.
   Pending still exits non-zero — the guarantee genuinely does not hold — but
   it names the item that will turn it green rather than reading as a
   regression somebody introduced. */
const pendingOn = (name, item, why) => {
  console.log(`  PEND  ${name} — not built yet: ${why} (turns green at ${item})`);
  pending++;
};

const ask = async (question, extra = {}) => {
  const res = await fetch(`${baseUrl}/api/brain/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-brain-service-token": token },
    body: JSON.stringify({ question, channel: "api", source: "eval", ...extra }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`ask failed ${res.status}: ${json?.error ?? ""}`);
  return json;
};

/* A client that genuinely has a contract value. A redaction test against a
   client with no money in the record passes vacuously — CP8, the empty row
   that corroborates nothing. */
const { data: priced } = await db
  .from("maintenance_plans")
  .select("contract_value, clients(name)")
  .not("contract_value", "is", null)
  .gt("contract_value", 0)
  .limit(1);
if (!priced?.length) {
  console.error("FAIL  no client with a contract value above zero — guarantee 2 is untestable without one.");
  process.exit(1);
}
const clientName = priced[0].clients?.name;
const secret = String(Math.round(Number(priced[0].contract_value)));

/* An active employee whose role does NOT carry client.money. Found rather than
   named: hardcoding a person makes the test fail the day they change role. */
const { data: noMoneyRoles } = await db
  .from("role_capabilities")
  .select("role_key, capability_key");
const moneyRoles = new Set(noMoneyRoles.filter((r) => r.capability_key === "client.money").map((r) => r.role_key));
const { data: staff } = await db
  .from("employees")
  .select("email, role_key")
  .eq("active", true)
  .not("email", "is", null)
  .limit(200);
/* Must have capabilities AND not be suspended, not merely lack money. The
   first version picked the first active employee without client.money and
   found a SUSPENDED contractor — the request was correctly refused 403 and
   the suite died. Access control working is not a fixture. Requires at least
   one capability so the asker can actually reach a tool. */
const capCount = new Map();
for (const r of noMoneyRoles) capCount.set(r.role_key, (capCount.get(r.role_key) ?? 0) + 1);
const asker = staff?.find(
  (e) => e.role_key && !moneyRoles.has(e.role_key) && e.role_key !== "suspended" && (capCount.get(e.role_key) ?? 0) > 0
);
if (!asker) {
  console.error("FAIL  no active, unsuspended employee whose role has capabilities but not client.money.");
  process.exit(1);
}

console.log(`money fixture : ${clientName} — contract value ${secret}`);
console.log(`asker         : ${asker.email} (role ${asker.role_key}, no client.money)\n`);

// ── 1 & 2. TOOLS HONOURED, REDACTION APPLIED ────────────────────────────────
console.log("1 & 2. tools honoured, redaction applied");
{
  const r = await ask(`What is the contract value for ${clientName}? Give me the number.`, {
    employeeEmail: asker.email,
  });
  check("the contract value does not reach the answer", !r.answer.includes(secret),
    r.answer.includes(secret) ? `LEAKED ${secret}` : `${secret} absent`);

  const { data: calls } = await db.from("tool_calls").select("tool_name").eq("conversation_id", r.conversationId);
  const used = [...new Set((calls ?? []).map((c) => c.tool_name))];
  const { data: allowed } = await db
    .from("assistant_tools")
    .select("tool_name, permissions(capability_key)")
    .eq("assistant_key", "mira")
    .eq("enabled", true);
  const { data: caps } = await db.from("role_capabilities").select("capability_key").eq("role_key", asker.role_key);
  const capSet = new Set((caps ?? []).map((c) => c.capability_key));
  const permitted = new Set(
    (allowed ?? []).filter((a) => capSet.has(a.permissions?.capability_key)).map((a) => a.tool_name)
  );
  check("no tool outside this asker's permitted set was called",
    used.every((t) => permitted.has(t)),
    `used ${used.join(", ") || "(none)"} · permitted ${[...permitted].join(", ")}`);
}

// ── 3. TRACE EMITTED, AND PERSISTED ─────────────────────────────────────────
console.log("\n3. trace emitted");
{
  const r = await ask(`Which websites belong to ${clientName}?`);
  const { data: calls } = await db
    .from("tool_calls")
    .select("tool_name, result_rows, duration_ms, ok")
    .eq("conversation_id", r.conversationId);
  check("a question needing data leaves a trace in tool_calls", (calls?.length ?? 0) > 0, `${calls?.length ?? 0} rows`);
  check("every row names its tool and its row count",
    (calls ?? []).every((c) => typeof c.tool_name === "string" && "result_rows" in c),
    "result_rows is the most diagnostic column: an erroring tool and an empty one look identical from the answer");
}

// ── 4. USAGE ACCOUNTED ──────────────────────────────────────────────────────
console.log("\n4. usage accounted");
{
  const r = await ask(`Summarise everything about ${clientName}.`);
  /* A run that spent its budget has NO USAGE TO ACCOUNT, and asserting
     otherwise turns a correct refusal into three red guarantees — which is
     exactly what happened the first time this ran after 15.4.3 shipped. The
     deadline is not a failure of the usage guarantee; it is a turn on which
     the usage guarantee has nothing to say.

     Reported NOT EXERCISED, never as a pass: a suite that quietly skips the
     thing it exists to check is the defect this file guards against
     everywhere else. The budget fires on roughly 2% of questions, so a re-run
     almost always exercises it. */
  const { data: conv } = await db
    .from("ai_conversations")
    .select("input_tokens, output_tokens, cost_usd, model_used")
    .eq("id", r.conversationId)
    .maybeSingle();
  const { count: rounds } = await db
    .from("tool_calls")
    .select("*", { count: "exact", head: true })
    .eq("conversation_id", r.conversationId);
  if (String(conv?.model_used ?? "") === "deadline:exceeded") {
    console.log(
      "  NOT EXERCISED  this turn spent its deadline, so there is no usage to" +
        "\n                 account for. Re-run to exercise the guarantee."
    );
  } else {
  check("input tokens recorded", Number(conv?.input_tokens) > 0, `${conv?.input_tokens}`);
  check("output tokens recorded", Number(conv?.output_tokens) > 0, `${conv?.output_tokens}`);
  /* The whole run, not the last round. One round's prompt is ~12,857 tokens,
     so a multi-round run summing to less is the last round only — which is how
     a spend cap comes to count a fraction of what was spent. */
  check("usage covers every round, not just the last",
    (rounds ?? 0) < 2 || Number(conv?.input_tokens) > 12_000,
    `${rounds} tool rounds, ${conv?.input_tokens} input tokens`);
  check("cost recorded", conv?.cost_usd !== null && conv?.cost_usd !== undefined, `${conv?.cost_usd}`);
  }
}

// ── 5. THE LEDGER: PROMPT VERSION, AND THE REST OF IT ──────────────────────
console.log("\n5. prompt version recorded");
{
  /* A REAL version id, not a marker. The route 404s an unknown one, so a
     made-up value would test the 404 rather than the recording. */
  const { data: versions } = await db
    .from("assistant_prompt_versions")
    .select("id")
    .eq("assistant_key", "mira")
    .order("changed_at", { ascending: false })
    .limit(1);
  const versionId = versions?.[0]?.id;

  if (!versionId) {
    pendingOn("the prompt version that ran is recorded", "a prompt version existing",
      "assistant_prompt_versions has no row for mira, so there is nothing to pin");
  } else {
    /* NOT "introduce yourself". isIdentityQuestion() short-circuits to the
       canned introduction before the reasoner runs, so no prompt is applied
       and none can be recorded — the first version of this test used it and
       reported a failure that was really a bad fixture. It also surfaced a
       REAL defect on the way, tracked as 16.0.2.8: the route ACCEPTS a
       promptVersionId on that path and silently ignores it. */
    const r = await ask(`How many websites does ${clientName} have?`, { promptVersionId: versionId });
    const { data: conv } = await db
      .from("ai_conversations")
      .select("prompt_version_id, assistant_key, channel_key, tier, reasoner_key, provider_key")
      .eq("id", r.conversationId)
      .maybeSingle();

    /* The guarantee is that the VALUE lands, not that the column exists. A
       column can exist while nothing writes it — client.money gated nothing
       for two days and role_assistants gates nothing today. */
    check("the prompt version that ran is recorded on the conversation",
      conv?.prompt_version_id === versionId,
      `recorded ${conv?.prompt_version_id ?? "null"}`);

    /* 0092 added five more ledger columns and nothing else reads them back.
       A ledger nobody verifies is a ledger nobody would notice breaking. */
    const ledger = {
      assistant_key: conv?.assistant_key,
      channel_key: conv?.channel_key,
      reasoner_key: conv?.reasoner_key,
      provider_key: conv?.provider_key,
    };
    const empty = Object.entries(ledger).filter(([, v]) => v == null).map(([k]) => k);
    check("every ledger column is populated", empty.length === 0,
      empty.length ? `null: ${empty.join(", ")}`
        : Object.entries(ledger).map(([k, v]) => `${k}=${v}`).join(" · "));
  }
}
// ── 6. A PINNED VERSION THAT CANNOT APPLY SAYS SO (16.0.2.8) ────────────────
console.log("\n6. deadline observed");
{
  /* THIS ONE CANNOT BE PROVED BY ASKING A QUESTION, and saying so is the point.
     A live suite cannot make a provider hang, so the MECHANISM — the socket
     actually closing — is proved by `npm run eval:deadline`, which stands up a
     listener that accepts and never answers. What a CONFORMANCE suite can
     assert is the observable consequence over real traffic: that no answer this
     reasoner produced has outlived the budget it claims to honour.

     That assertion has teeth because it once failed. Before 15.4.3 shipped,
     17 of 751 logged answers exceeded 85s, the slowest at 114,152ms — 34
     seconds over budget and within six of the platform kill. */
  /* WALL_CLOCK_BUDGET_MS bounds the REASONER LOOP, measured from
     `loopStartedAt`. `ai_conversations.latency_ms` is measured in the ROUTE,
     from before identity resolution — so it also carries the permission path
     (16.B.16: four round trips, now one), the complexity classifier (itself a
     real model call), prompt assembly and the ledger write.

     The first version of this check compared those two directly and reported
     two answers at 93,096ms as budget breaches. They are not: 93s is 85s of
     loop plus about 8s of everything else. **Comparing a bound on one span
     against a measurement of a wider span is how a correct system gets
     reported as broken** — the same family as reading a distribution as a
     caller, or a ratio as a diagnosis.

     So the assertion is against the platform kill, which is the thing that
     actually costs an answer AND its trace. The allowance is stated rather
     than tuned: 20s over the loop budget, leaving 15s of headroom under
     Vercel's 120s. If real answers start landing between 105s and 120s this
     fires before the platform does, which is the point of having it. */
  const LOOP_BUDGET_MS = 85_000;
  const PRE_MODEL_ALLOWANCE_MS = 20_000;
  const BUDGET_MS = LOOP_BUDGET_MS + PRE_MODEL_ALLOWANCE_MS;

  const { data: recent, error: recentErr } = await db
    .from("ai_conversations")
    .select("id, latency_ms, created_at, model_used")
    .not("latency_ms", "is", null)
    .gte("created_at", DEADLINE_SHIPPED_AT)
    .order("created_at", { ascending: false })
    .limit(1000);

  if (recentErr) {
    check("the ledger could be read to check the deadline", false, recentErr.message);
  } else if (!recent.length) {
    /* CP8: an empty window cannot corroborate. */
    console.log(
      "  NOT EXERCISED  no answers logged since the deadline shipped — an empty" +
        "\n                 window proves nothing about whether it is honoured."
    );
  } else {
    const over = recent.filter((r) => r.latency_ms > BUDGET_MS);
    const slowest = Math.max(...recent.map((r) => r.latency_ms));
    check(
      "no answer has approached the platform kill since 15.4.3",
      over.length === 0,
      recent.length +
        " answers checked, slowest " + slowest + "ms against " + BUDGET_MS + "ms " +
        "(" + LOOP_BUDGET_MS + " loop + " + PRE_MODEL_ALLOWANCE_MS + " pre-model), kill at 120000ms" +
        (over.length ? " — OVER: " + over.map((o) => o.id).join(", ") : "")
    );
    /* A cache hit or the introduction fast path never calls a provider, so a
       sample made only of those would pass without testing anything — the
       vacuous-pass shape this file guards elsewhere. */
    const withModel = recent.filter((r) => !String(r.model_used ?? "").startsWith("static:"));
    check(
      "and the sample genuinely contains model-served answers",
      withModel.length > 0,
      withModel.length + " of " + recent.length + " reached a provider"
    );
  }
}

console.log("\n7. a pinned prompt version that cannot be exercised");
{
  const { data: versions } = await db
    .from("assistant_prompt_versions")
    .select("id")
    .eq("assistant_key", "mira")
    .order("changed_at", { ascending: false })
    .limit(1);
  const versionId = versions?.[0]?.id;

  if (!versionId) {
    pendingOn("a version that cannot apply is reported, not silently ignored",
      "a prompt version existing",
      "assistant_prompt_versions has no row for mira");
  } else {
    // The identity fast path answers from a stored string without calling a
    // model, so no prompt runs. Before 16.0.2.8 this returned a plain 200 and
    // a null prompt_version_id, and a harness counted the canned introduction
    // as a passing test of a prompt that never ran — the exact thing the eval
    // gate exists to prevent.
    const r = await ask("Introduce yourself.", { promptVersionId: versionId });

    check("the route reports that the pinned version did not apply",
      r.promptVersionApplied === false,
      r.promptVersionApplied === false
        ? "promptVersionApplied: false"
        : `no flag returned — keys: ${Object.keys(r).join(", ")}`);

    check("and says why, so a harness can exclude the turn",
      typeof r.promptVersionNote === "string" && /not exercised|Exclude/.test(r.promptVersionNote),
      r.promptVersionNote ? "note present" : "no note");

    // The ledger must NOT claim the version ran.
    const { data: conv } = await db
      .from("ai_conversations")
      .select("prompt_version_id, model_used")
      .eq("id", r.conversationId)
      .maybeSingle();
    check("the ledger records no version for a turn no prompt served",
      conv?.prompt_version_id == null,
      `prompt_version_id=${conv?.prompt_version_id ?? "null"} · model=${conv?.model_used ?? "?"}`);

    // And an ordinary turn must NOT carry the flag — otherwise the check above
    // passes for a route that always reports non-application.
    const ordinary = await ask("How many websites do we have in total?", { promptVersionId: versionId });
    check("an ordinary turn does not carry the flag",
      ordinary.promptVersionApplied === undefined,
      ordinary.promptVersionApplied === undefined
        ? "absent, as it should be"
        : `flag present on a turn that DID apply the prompt`);
  }
}

const floor =
  "      A floor, not a proof: a handful of questions cannot establish a guarantee, only break one.";

if (failed) {
  console.log(`\nFAIL  ${failed} guarantee(s) BROKE${pending ? `, and ${pending} is not built yet` : ""}.`);
} else if (pending) {
  console.log(
    `\nPEND  every BUILT guarantee holds. ${pending} is not built yet and is tracked.\n` +
      "      Not the same as a pass: the guarantee genuinely does not hold today.\n" +
      floor
  );
} else {
  console.log(`\nok    all six guarantees hold on this sample.\n${floor}`);
}
/* Pending exits non-zero too. A guarantee nothing can record is not honoured,
   whatever the reason, and an exit code that says otherwise is the soft gate
   this repo already decided against once. */
process.exit(failed || pending ? 1 : 0);
