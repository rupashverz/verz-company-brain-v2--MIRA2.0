#!/usr/bin/env node
/**
 * DISABLING KIMI'S THINKING: DOES IT STAY CORRECT? (ROADMAP 6.16.7)
 *
 *   npm run probe:thinking-quality
 *
 * `probe:reasoning-effort` established that the knob exists and that three of
 * four spellings are accepted-but-inert. Only `thinking: {type:"disabled"}`
 * actually moves anything — on a trivial question it took reasoning tokens from
 * 26 to 1 and wall clock from 1,163ms to 436ms.
 *
 * **That is not permission to ship it.** CLAUDE.md's benchmarking rule exists
 * for exactly this shape: *"pass rate beside latency so a fast wrong model can
 * never win the order."* Kimi is a reasoning model; the deliberation is where
 * it decides WHICH TOOLS TO CALL. Turning it off could plausibly make it skip a
 * lookup and answer from nothing — faster, and wrong, which is the worst
 * outcome this system can produce.
 *
 * So this runs the REAL tool loop against the REAL database, on real question
 * shapes, twice: thinking on, thinking disabled. It reports latency AND what
 * each arm actually did — which tools it called, and whether the answer
 * contains the fact the question asked for.
 *
 * ── HOW CORRECTNESS IS JUDGED, AND ITS HONEST LIMIT ────────────────────────
 *
 * Each question carries a `must` — a string that has to appear in a correct
 * answer, taken from the live database rather than typed here, so the check
 * cannot drift from the data. That catches the failure that matters (answering
 * without looking) and does NOT judge phrasing, completeness or tone. A pass
 * here means "it found the right fact", not "the answer is good".
 *
 * Read-only. Same SELECTs the real tools issue; writes nothing, so no
 * conversation row and nothing reaching the spend cap.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { loadRealToolDefs, asChatTools } from "./real-tool-defs.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
if (!KEY) {
  console.error("probe:thinking-quality needs MOONSHOT_API_KEY — it calls the real model.");
  process.exit(2);
}
const sb = v2Client(env);
const MODEL = "kimi-k2.6";
const TOOLS = asChatTools(loadRealToolDefs());
const now = () => Number(process.hrtime.bigint() / 1_000_000n);

/** The same reads the real tools issue — the search is the broadened one (0057). */
async function resolve(q) {
  const raw = String(q ?? "").trim().slice(0, 60);
  if (!raw) return [];
  const like = `%${raw.toLowerCase().replace(/[^a-z0-9]/g, "")}%`;
  const parts = await Promise.all([
    sb.from("clients").select("id").ilike("name", `%${raw}%`).limit(15),
    sb.from("clients").select("id").ilike("name_searchable", like).limit(15),
    sb.from("contacts").select("client_id").ilike("full_name_searchable", like).limit(15),
    sb.from("maintenance_plans").select("client_id").ilike("project_name_searchable", like).limit(15),
    sb.from("client_aliases").select("client_id").ilike("alias_searchable", like).limit(15),
    sb.from("websites").select("client_id").ilike("domain", like).limit(15),
  ]);
  for (const r of parts) if (r.error) throw new Error(`resolve: ${r.error.message}`);
  const ids = new Set();
  for (const r of parts) for (const row of r.data ?? []) if (row.id ?? row.client_id) ids.add(row.id ?? row.client_id);
  if (!ids.size) return [];
  const { data } = await sb.from("clients").select("id, name").in("id", [...ids].slice(0, 15));
  return data ?? [];
}

async function run(name, args) {
  const id = String(args.clientId ?? "");
  const line = (t) =>
    sb.from("v_service_expiry")
      .select("id, description, provider, domain, expires_at, days_until_expiry, status")
      .eq("client_id", id).eq("line_type", t);
  switch (name) {
    case "search_clients":
      return { matches: await resolve(args.query) };
    case "find_client":
    case "client_360": {
      let cid = id;
      if (!cid) {
        const m = await resolve(args.query);
        if (m.length !== 1) return { matches: m };
        cid = m[0].id;
      }
      const [c, contacts, sites, plans, lines] = await Promise.all([
        sb.from("clients").select("*").eq("id", cid).maybeSingle(),
        sb.from("contacts").select("*").eq("client_id", cid),
        sb.from("websites").select("*").eq("client_id", cid),
        sb.from("v_maintenance_expiry").select("*").eq("client_id", cid),
        sb.from("v_service_expiry").select("*").eq("client_id", cid),
      ]);
      return { client: c.data, contacts: contacts.data, websites: sites.data, maintenance_plans: plans.data, service_lines: lines.data };
    }
    case "get_hosting": return { rows: (await line("hosting")).data ?? [] };
    case "get_domains": return { rows: (await line("domain")).data ?? [] };
    case "get_ssl": return { rows: (await line("ssl")).data ?? [] };
    case "get_cdn": return { rows: (await line("cdn")).data ?? [] };
    case "get_contacts": return { rows: (await sb.from("contacts").select("id, full_name, email, phone, role, is_primary").eq("client_id", id)).data ?? [] };
    case "get_maintenance": return { rows: (await sb.from("v_maintenance_expiry").select("id, project_name, plan_type, start_date, end_date, days_until_end").eq("client_id", id)).data ?? [] };
    case "get_service_credits": return { rows: (await sb.from("v_maintenance_expiry").select("id, project_name, contracted_man_hours, used_man_hours, bal_man_hours, credit_type").eq("client_id", id)).data ?? [] };
    case "get_websites": return { rows: (await sb.from("websites").select("id, domain, primary_url, technology, status").eq("client_id", id)).data ?? [] };
    default: return { error: `${name} is not dispatched by this probe.` };
  }
}

async function chat(messages, extra) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, tool_choice: "auto", max_tokens: 1200, ...extra }),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 140)}`);
      return await res.json();
    } catch (err) {
      if (attempt === 4) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

const SYSTEM =
  "You are MIRA, Verz Design's internal assistant. Answer from Verz's own records using the tools. " +
  "Call every tool you need; you may call several at once.";

async function loop(question, extra) {
  const started = now();
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: question }];
  const chosen = [];
  let rounds = 0;
  let reasoning = 0;
  for (let i = 0; i < 6; i++) {
    const res = await chat(messages, extra);
    rounds++;
    const u = res.usage ?? {};
    reasoning += u.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? 0;
    const msg = res.choices?.[0]?.message;
    const calls = msg?.tool_calls ?? [];
    if (!calls.length) {
      return { rounds, chosen, reasoning, ms: now() - started, answer: String(msg?.content ?? "") };
    }
    messages.push(msg);
    const out = await Promise.all(calls.map((c) => run(c.function.name, JSON.parse(c.function.arguments || "{}")).catch((e) => ({ error: String(e.message ?? e) }))));
    calls.forEach((c, k) => {
      chosen.push(c.function.name);
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out[k]).slice(0, 12000) });
    });
  }
  return { rounds, chosen, reasoning, ms: now() - started, answer: "(gave up)" };
}

// ── THE NINE v1 QUESTIONS, WITH THEIR OWN CHECKERS ─────────────────────────
//
// NOT a set of questions written here. `lib/brain/eval-suite.ts` is the single
// definition of what counts as a correct answer, shared by the CLI suite and
// the console's Test button precisely so the two cannot disagree — CLAUDE.md
// records the day they did. A probe that invented its own three questions and
// judged them on substring containment (the first version of this file) is a
// smoke test; this is the bar the system is actually held to.
//
// `readFixtureDates` reads the real dates so the expiry checks compare against
// the database rather than against a hardcoded date that drifts.
const { buildEvalQuestions, readFixtureDates } = await import("../lib/brain/eval-suite.ts");
const QUESTIONS = buildEvalQuestions(await readFixtureDates(sb));

console.log("DISABLING KIMI'S THINKING — DOES IT STAY CORRECT? (ROADMAP 6.16.7)");
console.log("═".repeat(78));
console.log(`  model ${MODEL} · the real 18-tool array · real database reads`);
console.log(`  judged by lib/brain/eval-suite.ts — the same ${QUESTIONS.length} questions as eval:v1\n`);

const ARMS = [
  ["thinking ON ", {}],
  ["thinking OFF", { thinking: { type: "disabled" } }],
];
const totals = {};
for (const [label] of ARMS) totals[label] = { ms: 0, rounds: 0, reasoning: 0, correct: 0 };

for (const { question: q, check, why } of QUESTIONS) {
  console.log(`  "${q}"`);
  for (const [label, extra] of ARMS) {
    const r = await loop(q, extra);
    // The suite's OWN checker, not a substring of my choosing.
    const correct = check(r.answer);
    const t = totals[label];
    t.ms += r.ms; t.rounds += r.rounds; t.reasoning += r.reasoning; t.correct += correct ? 1 : 0;
    console.log(
      `     ${label} ${String(r.ms).padStart(6)}ms · ${r.rounds} rounds · ${String(r.reasoning).padStart(5)} reasoning tok · ` +
        `${correct ? "CORRECT" : "*** WRONG ***"} · tools: ${r.chosen.join(", ") || "(none)"}`
    );
    if (!correct) console.log(`        answer: ${r.answer.slice(0, 160).replace(/\s+/g, " ")}`);
  }
  console.log("");
}

const n = QUESTIONS.length;
console.log("═".repeat(78));
for (const [label] of ARMS) {
  const t = totals[label];
  console.log(`  ${label}  ${Math.round(t.ms / n)}ms avg · ${(t.rounds / n).toFixed(1)} rounds · ${t.reasoning} reasoning tokens · ${t.correct}/${n} correct`);
}
const on = totals["thinking ON "];
const off = totals["thinking OFF"];
console.log("");
if (off.correct < on.correct) {
  console.log("  VERDICT: DO NOT SHIP IT. Disabling thinking lost correctness, and a faster");
  console.log("  wrong answer is the worst thing this system can produce.");
} else if (off.ms < on.ms * 0.8) {
  console.log(`  VERDICT: WORTH PURSUING — same correctness, ${Math.round((1 - off.ms / on.ms) * 100)}% faster on this sample.`);
  console.log("  Next step is the real three-question latency harness plus eval:v1 at 9/9,");
  console.log("  not this. Three questions judged on substring containment is a smoke test.");
} else {
  console.log("  VERDICT: NOT THE LEVER IT LOOKED LIKE. Correctness held but the time did not");
  console.log("  move enough to be worth the risk — the deliberation this removes is spent");
  console.log("  on tool selection, which a real question needs and a one-word reply does not.");
}
