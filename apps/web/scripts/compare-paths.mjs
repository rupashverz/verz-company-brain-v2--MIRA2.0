#!/usr/bin/env node
/**
 * END TO END: the old path vs the specialists, on the same questions.
 *
 *   npm run compare:paths
 *
 * `compare:tools` measured the DATABASE side and found the specialists 3-4x
 * smaller in payload and a noise-level 24ms slower in tool time. That is not
 * the number Rupash's decision needs: *"see if new is faster or old. if new is
 * faster then delete the old."* Faster means the answer arriving, and 96% of
 * that is model time.
 *
 * ── WHY THE LIVE API CANNOT ANSWER THIS ─────────────────────────────────────
 *
 * Both tool sets are offered in production right now, and the model picks. It
 * picks `find_client` every time — measured: a question asking ONLY for hosting
 * still resolved through `find_client`, because that tool's own description
 * says *"PREFER THIS when a question names one client"*. So the live endpoint
 * cannot compare the paths; it can only show which one the description wins.
 *
 * This runs the real loop twice against the real model, with the tool set as
 * the ONLY difference:
 *
 *   OLD   search_clients + find_client + client_360
 *   NEW   search_clients + the eight specialists
 *
 * Same question, same model, same data. Model rounds, tokens and wall clock
 * are reported for each, because those are what "faster" is made of.
 *
 * Read-only: it executes the same SELECTs the tools would and writes nothing.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
const sb = v2Client(env);
const MODEL = "kimi-k2.6";

const now = () => Number(process.hrtime.bigint() / 1_000_000n);

const P = (name, description, props = { clientId: { type: "string", description: "The client's id." } }, required = ["clientId"]) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties: props, required } },
});

const SEARCH = P(
  "search_clients",
  "Find a client by name, domain, contact or email. Returns a LIST of {id, name} and nothing else.",
  { query: { type: "string", description: "Name, domain, contact or email." } },
  ["query"]
);

const OLD_TOOLS = [
  SEARCH,
  P("find_client", "PREFER THIS when a question names one client: searches, and when it resolves to one client returns that client's FULL record — contacts, websites, maintenance contracts with hours, domain/hosting/SSL/CDN lines and recent tickets.", { query: { type: "string", description: "Name or domain." } }, ["query"]),
  P("client_360", "Everything Verz knows about one client: contacts, websites, maintenance contracts, domain/hosting/SSL/CDN lines and recent tickets."),
];

const NEW_TOOLS = [
  SEARCH,
  P("get_maintenance", "MAINTENANCE CONTRACTS for one client and nothing else: plan type, dates, days until each ends."),
  P("get_service_credits", "SERVICE CREDITS (man-hours) for one client and nothing else: contracted, used, remaining, paid or free."),
  P("get_domains", "DOMAIN REGISTRATIONS for one client and nothing else: domain, provider, expiry."),
  P("get_hosting", "HOSTING LINES for one client and nothing else: plan, provider, expiry."),
  P("get_ssl", "SSL CERTIFICATES for one client and nothing else: which are on file and their expiry dates."),
  P("get_contacts", "CONTACTS for one client and nothing else."),
  P("get_websites", "WEBSITES for one client and nothing else, each with its derived status."),
];

/** The same reads the real tools issue. */
async function run(name, args) {
  const id = String(args.clientId ?? "");
  const sel = (t, cols, extra) => {
    let q = sb.from(t).select(cols).eq("client_id", id);
    if (extra) q = q.eq("line_type", extra);
    return q;
  };
  switch (name) {
    case "search_clients": {
      const { data } = await sb.from("clients").select("id, name").ilike("name", `%${String(args.query ?? "").slice(0, 40)}%`).limit(5);
      return { matches: data ?? [] };
    }
    case "find_client":
    case "client_360": {
      let cid = id;
      if (!cid) {
        const { data } = await sb.from("clients").select("id").ilike("name", `%${String(args.query ?? "").slice(0, 40)}%`).limit(1);
        cid = data?.[0]?.id ?? "";
      }
      if (!cid) return { error: "not found" };
      const [c, contacts, sites, plans, lines, tickets] = await Promise.all([
        sb.from("clients").select("*").eq("id", cid).maybeSingle(),
        sb.from("contacts").select("*").eq("client_id", cid),
        sb.from("websites").select("*").eq("client_id", cid),
        sb.from("maintenance_plans").select("*").eq("client_id", cid),
        sb.from("service_lines").select("*").eq("client_id", cid),
        sb.from("tickets").select("id, subject, status, created_at").eq("client_id", cid).limit(5),
      ]);
      return { client: c.data, contacts: contacts.data, websites: sites.data, maintenance_plans: plans.data, service_lines: lines.data, recent_tickets: tickets.data };
    }
    case "get_maintenance":      return { rows: (await sel("v_maintenance_expiry", "id, project_name, plan_type, start_date, end_date, days_until_end")).data ?? [] };
    case "get_service_credits":  return { rows: (await sel("v_maintenance_expiry", "id, project_name, contracted_man_hours, used_man_hours, bal_man_hours, credit_type")).data ?? [] };
    case "get_domains":          return { rows: (await sel("v_service_expiry", "id, description, provider, domain, expires_at, days_until_expiry, status", "domain")).data ?? [] };
    case "get_hosting":          return { rows: (await sel("v_service_expiry", "id, description, provider, domain, expires_at, days_until_expiry, status", "hosting")).data ?? [] };
    case "get_ssl":              return { rows: (await sel("v_service_expiry", "id, description, provider, domain, expires_at, days_until_expiry, status", "ssl")).data ?? [] };
    case "get_contacts":         return { rows: (await sel("contacts", "id, full_name, email, phone, role, is_primary")).data ?? [] };
    case "get_websites":         return { rows: (await sel("websites", "id, domain, primary_url, technology, status")).data ?? [] };
    default: return { error: `no such tool: ${name}` };
  }
}

async function chat(messages, tools) {
  const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: "auto", max_tokens: 1200 }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return res.json();
}

/** The real loop: model, tools in PARALLEL, model, until it answers. */
async function loop(question, tools) {
  const started = now();
  const messages = [
    { role: "system", content: "You are MIRA, Verz Design's internal assistant. Answer from Verz's own records using the tools. Call every tool you need; you may call several at once." },
    { role: "user", content: question },
  ];
  let rounds = 0;
  let toolCalls = 0;
  let inputTokens = 0;
  let toolMs = 0;

  for (let i = 0; i < 6; i++) {
    const res = await chat(messages, tools);
    rounds++;
    inputTokens += res.usage?.prompt_tokens ?? 0;
    const msg = res.choices?.[0]?.message;
    const calls = msg?.tool_calls ?? [];
    if (!calls.length) {
      return { rounds, toolCalls, inputTokens, toolMs, msTaken: now() - started, answer: msg?.content ?? "" };
    }
    messages.push(msg);
    toolCalls += calls.length;
    const t0 = now();
    // PARALLEL, matching what reasoner.ts now does with a round's calls.
    const results = await Promise.all(
      calls.map((c) => run(c.function.name, JSON.parse(c.function.arguments || "{}")).catch((e) => ({ error: String(e.message ?? e) })))
    );
    toolMs += now() - t0;
    calls.forEach((c, k) => {
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(results[k]).slice(0, 12000) });
    });
  }
  return { rounds, toolCalls, inputTokens, toolMs, msTaken: now() - started, answer: "(gave up)" };
}

const QUESTIONS = [
  "Give me a complete overview of Sree Narayana Mission.",
  "When does the hosting for Sree Narayana Mission expire?",
  "How many service credit hours does Sree Narayana Mission have left?",
];

console.log("END TO END: client_360 path vs the specialists");
console.log("─".repeat(78));
console.log(`  model ${MODEL} · tools in parallel · same questions, same data\n`);

const totals = { old: { ms: 0, rounds: 0, tok: 0 }, new: { ms: 0, rounds: 0, tok: 0 } };

for (const q of QUESTIONS) {
  console.log(`  "${q}"`);
  const o = await loop(q, OLD_TOOLS);
  const n = await loop(q, NEW_TOOLS);
  totals.old.ms += o.msTaken; totals.old.rounds += o.rounds; totals.old.tok += o.inputTokens;
  totals.new.ms += n.msTaken; totals.new.rounds += n.rounds; totals.new.tok += n.inputTokens;
  console.log(`     OLD  ${String(o.msTaken).padStart(6)}ms · ${o.rounds} model rounds · ${o.toolCalls} tool calls · ${o.inputTokens} input tokens`);
  console.log(`     NEW  ${String(n.msTaken).padStart(6)}ms · ${n.rounds} model rounds · ${n.toolCalls} tool calls · ${n.inputTokens} input tokens`);
  console.log("");
}

const n = QUESTIONS.length;
console.log("─".repeat(78));
console.log(`  AVERAGE   OLD ${Math.round(totals.old.ms / n)}ms · ${(totals.old.rounds / n).toFixed(1)} rounds · ${Math.round(totals.old.tok / n)} input tokens`);
console.log(`            NEW ${Math.round(totals.new.ms / n)}ms · ${(totals.new.rounds / n).toFixed(1)} rounds · ${Math.round(totals.new.tok / n)} input tokens`);
console.log("");
const faster = totals.new.ms < totals.old.ms;
console.log(`  ${faster ? "THE SPECIALISTS ARE FASTER" : "THE OLD PATH IS FASTER"} by ${Math.abs(Math.round((totals.old.ms - totals.new.ms) / n))}ms per question on this sample.`);
console.log("  One sample is not a decision — identical questions have measured 21.9s to 39.5s");
console.log("  on this system, so re-run before acting on a small margin.");
