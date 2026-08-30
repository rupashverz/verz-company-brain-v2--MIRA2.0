#!/usr/bin/env node
/**
 * DOES DEMOTING `find_client` ACTUALLY GET THE SPECIALISTS USED?
 *
 *   npm run compare:descriptions
 *
 * Rupash, 2026-08-30, choosing between three ways to close the gap left by
 * 16.F.27: demote `find_client` and `client_360` so the model reaches for a
 * narrow tool when the question is narrow — and MEASURE it rather than assume.
 *
 * ── THE FINDING THIS EXISTS TO SETTLE ───────────────────────────────────────
 *
 * The eight specialised tools (0176) are declared, permitted, reachable and
 * effectively never called. Measured over every `tool_calls` row:
 *
 *   find_client   615      get_domains/hosting/ssl/cdn/maintenance   1 each
 *   client_360    337      get_contacts/service_credits/websites     0
 *
 * The cause is not subtle. `find_client`'s own description opens with
 * **"PREFER THIS when a question names one client"**, so the model is doing
 * exactly what it was told. "One tool, one thing" is true of the catalogue and
 * false of the behaviour.
 *
 * ── THE ONE VARIABLE ────────────────────────────────────────────────────────
 *
 * Both arms use the REAL tool array, read out of `lib/brain/tools.ts` by
 * `scripts/real-tool-defs.mjs` — same 18 tools, same parameters, same
 * everything. Arm B rewrites exactly TWO description strings. A harness that
 * hand-wrote its own tool text would be measuring the copy, which is what
 * `compare-paths.mjs` and `compare-tools.mjs` legitimately do for comparing
 * two SHAPES and cannot do for comparing two descriptions.
 *
 * ── WHAT IT MEASURES, AND WHAT IT CANNOT ────────────────────────────────────
 *
 * Reported per question: which tools the model chose, how many MODEL ROUNDS it
 * took, input tokens, and wall clock. Rounds and tool choice are the durable
 * signals; latency on any single run is noisy (identical questions have
 * measured 21.9s to 39.5s on this system), so each question runs on both arms
 * back to back and the summary states the spread rather than a single figure.
 *
 * **The honest limit, stated rather than buried.** The specialists take a
 * `clientId`, so a cold narrow question costs `search_clients` FIRST and then
 * the specialist — one extra model round, and model time is 96% of latency
 * here. Production's prefetch (16.A.7) fires `search_clients` speculatively at
 * request start, which removes that call's ~500ms of DATABASE time but NOT the
 * model round. This harness has no prefetch, so it slightly overstates DB time
 * on both arms equally; the round count, which is what actually costs, is
 * faithful.
 *
 * Read-only. It issues the same SELECTs the real tools issue and writes
 * nothing — no `ai_conversations` row, so nothing here reaches the spend cap
 * or the adoption figures.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { loadRealToolDefs, asChatTools } from "./real-tool-defs.mjs";

const env = loadEnvLocal();
const KEY = env.MOONSHOT_API_KEY;
if (!KEY) {
  console.error("compare:descriptions needs MOONSHOT_API_KEY — it calls the real model.");
  process.exit(2);
}
const sb = v2Client(env);
const MODEL = "kimi-k2.6";
const now = () => Number(process.hrtime.bigint() / 1_000_000n);

// ── THE TWO DESCRIPTIONS UNDER TEST ────────────────────────────────────────
//
// Rewritten to say what each tool is FOR rather than to claim precedence. The
// old text made the choice for the model; this hands it the actual trade —
// breadth against how much there is to read — and names the narrow tools so it
// knows they exist at the moment it is deciding.
//
// `search_clients` is named explicitly as the first step, because a specialist
// takes a clientId and the model cannot invent one. Leaving that implicit is
// how a "narrow" path turns into a failed tool call and a wasted round.
const DEMOTED = {
  find_client:
    "Search for a client and load their WHOLE record in one call: contacts, websites, maintenance contracts with " +
    "service-credit hours and credit_type, domain/hosting/SSL/CDN lines and recent tickets, starting with the same " +
    "`summary` client_360 returns. Use this for a BROAD question — 'tell me about X', 'what does X have with us', " +
    "an overview, or anything needing several different kinds of record at once. For ONE kind of record, call " +
    "search_clients to get the client's id and then the narrow tool for it (get_hosting, get_domains, get_ssl, " +
    "get_cdn, get_maintenance, get_service_credits, get_contacts, get_websites) — same data, far less to read. " +
    "Searches on company name, contact name, domain/URL in any format, project name, email or a colleague's email, " +
    "and any spelling whether or not it has spaces, capitals or punctuation. If several clients match it returns " +
    "the list instead, and you should pick the right id.",
  client_360:
    "Everything Verz knows about one client, for a BROAD question: contacts, websites, maintenance contracts (each " +
    "with service-credit hours and a credit_type of 'paid' or 'free'), domain/hosting/SSL/CDN lines and recent " +
    "tickets. Starts with a `summary` giving the company name(s), the primary contact with email and phone, how " +
    "many maintenance contracts are active vs expired, WHICH contract is current and when it ends, and the next " +
    "service expiry date. Every maintenance contract also carries contract_status (active/expired/not started) and " +
    "days_until_end — always state which are expired and which is live, with its date, rather than listing bare " +
    "periods. For ONE kind of record about this client, prefer the narrow tool for it (get_hosting, get_domains, " +
    "get_ssl, get_cdn, get_maintenance, get_service_credits, get_contacts, get_websites). Use the client id from " +
    "search_clients.",
};

const REAL = loadRealToolDefs();
const ARM_A = asChatTools(REAL);
const ARM_B = asChatTools(
  REAL.map((d) => (DEMOTED[d.name] ? { ...d, description: DEMOTED[d.name] } : d))
);

// Assert the arms differ in exactly the way intended, before spending money.
{
  const a = new Map(ARM_A.map((t) => [t.function.name, t.function.description]));
  const b = new Map(ARM_B.map((t) => [t.function.name, t.function.description]));
  const changed = [...a.keys()].filter((k) => a.get(k) !== b.get(k)).sort();
  if (changed.join(",") !== "client_360,find_client") {
    console.error(`compare:descriptions: expected exactly find_client+client_360 to differ, got: ${changed.join(", ") || "nothing"}`);
    process.exit(2);
  }
  if (a.get("find_client")?.includes("PREFER THIS") !== true) {
    console.error("compare:descriptions: arm A no longer says 'PREFER THIS' — the baseline this measures against has already changed.");
    process.exit(2);
  }
}

/** The same reads the real tools issue, dispatched by name. */
async function run(name, args) {
  const id = String(args.clientId ?? "");
  const line = (t) =>
    sb.from("v_service_expiry")
      .select("id, description, provider, domain, expires_at, days_until_expiry, status")
      .eq("client_id", id).eq("line_type", t);
  // THE SEARCH HAS TO BE THE REAL ONE OR THIS MEASURES NOTHING.
  //
  // The first version of this harness ran a plain `ilike` on `clients.name`,
  // and every arm scored 0 specialist calls with 0KB read — because Sree
  // Narayana Mission is filed under the client name **"Nishani"**, the exact
  // case CLAUDE.md records as the reason `search_clients` was broadened at
  // all. The model was not choosing badly; it was searching five times and
  // finding nothing, so the run measured this file's own defect.
  //
  // These are the same six columns `tools.ts` queries: the raw `ilike` on
  // name / contact / project / alias, plus the `_searchable` generated columns
  // (0057) that make spacing, capitals and punctuation stop deciding whether a
  // client exists, plus `websites.domain`.
  const resolve = async (q) => {
    const raw = String(q ?? "").trim().slice(0, 60);
    if (!raw) return [];
    const like = `%${raw.toLowerCase().replace(/[^a-z0-9]/g, "")}%`;
    const q6 = await Promise.all([
      sb.from("clients").select("id").ilike("name", `%${raw}%`).limit(15),
      sb.from("clients").select("id").ilike("name_searchable", like).limit(15),
      sb.from("contacts").select("client_id").ilike("full_name_searchable", like).limit(15),
      sb.from("maintenance_plans").select("client_id").ilike("project_name_searchable", like).limit(15),
      sb.from("client_aliases").select("client_id").ilike("alias_searchable", like).limit(15),
      sb.from("websites").select("client_id").ilike("domain", like).limit(15),
    ]);
    for (const r of q6) if (r.error) throw new Error(`resolve: ${r.error.message}`);
    const ids = new Set();
    for (const r of q6) for (const row of r.data ?? []) if (row.id ?? row.client_id) ids.add(row.id ?? row.client_id);
    if (!ids.size) return [];
    const { data, error } = await sb.from("clients").select("id, name").in("id", [...ids].slice(0, 15));
    if (error) throw new Error(`resolve names: ${error.message}`);
    return data ?? [];
  };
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
      const [c, contacts, sites, plans, lines, tickets] = await Promise.all([
        sb.from("clients").select("*").eq("id", cid).maybeSingle(),
        sb.from("contacts").select("*").eq("client_id", cid),
        sb.from("websites").select("*").eq("client_id", cid),
        sb.from("v_maintenance_expiry").select("*").eq("client_id", cid),
        sb.from("v_service_expiry").select("*").eq("client_id", cid),
        sb.from("tickets").select("id, subject, status, created_at").eq("client_id", cid).limit(5),
      ]);
      return {
        client: c.data, contacts: contacts.data, websites: sites.data,
        maintenance_plans: plans.data, service_lines: lines.data, recent_tickets: tickets.data,
      };
    }
    case "get_maintenance":
      return { rows: (await sb.from("v_maintenance_expiry").select("id, project_name, plan_type, start_date, end_date, days_until_end").eq("client_id", id)).data ?? [] };
    case "get_service_credits":
      return { rows: (await sb.from("v_maintenance_expiry").select("id, project_name, contracted_man_hours, used_man_hours, bal_man_hours, credit_type").eq("client_id", id)).data ?? [] };
    case "get_domains":  return { rows: (await line("domain")).data ?? [] };
    case "get_hosting":  return { rows: (await line("hosting")).data ?? [] };
    case "get_ssl":      return { rows: (await line("ssl")).data ?? [] };
    case "get_cdn":      return { rows: (await line("cdn")).data ?? [] };
    case "get_contacts": return { rows: (await sb.from("contacts").select("id, full_name, email, phone, role, is_primary").eq("client_id", id)).data ?? [] };
    case "get_websites": return { rows: (await sb.from("websites").select("id, domain, primary_url, technology, status").eq("client_id", id)).data ?? [] };
    default:
      // Every other tool exists in the array (so the prompt is faithful) but is
      // out of scope for these questions. Answered honestly rather than faked.
      return { error: `${name} is not dispatched by this harness — it is not part of what these questions measure.` };
  }
}

/**
 * Retries a transient failure rather than losing the run.
 *
 * A single `ECONNRESET` killed a full pass of this harness mid-question, which
 * costs every model call already spent and — worse — invites re-running until
 * a pass completes, which is how a comparison quietly becomes a search for the
 * result you wanted. Retried here so a network blip does not decide anything.
 * A non-retryable HTTP error still throws.
 */
async function chat(messages, tools) {
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch("https://api.moonshot.ai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: "auto", max_tokens: 1200 }),
      });
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 120)}`);
      } else {
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
        return await res.json();
      }
    } catch (err) {
      // A thrown non-HTTP error is a transport failure (ECONNRESET and
      // friends). An HTTP error raised above is rethrown on the last attempt.
      lastErr = err;
    }
    if (attempt < 4) await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw lastErr;
}

const SYSTEM =
  "You are MIRA, Verz Design's internal assistant. Answer from Verz's own records using the tools. " +
  "Call every tool you need; you may call several at once.";

async function loop(question, tools) {
  const started = now();
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: question }];
  const chosen = [];
  let rounds = 0;
  let inputTokens = 0;
  let payloadBytes = 0;

  for (let i = 0; i < 6; i++) {
    const res = await chat(messages, tools);
    rounds++;
    inputTokens += res.usage?.prompt_tokens ?? 0;
    const msg = res.choices?.[0]?.message;
    const calls = msg?.tool_calls ?? [];
    if (!calls.length) {
      return { rounds, chosen, inputTokens, payloadBytes, ms: now() - started, answer: msg?.content ?? "" };
    }
    messages.push(msg);
    const results = await Promise.all(
      calls.map((c) => run(c.function.name, JSON.parse(c.function.arguments || "{}")).catch((e) => ({ error: String(e.message ?? e) })))
    );
    calls.forEach((c, k) => {
      chosen.push(c.function.name);
      const body = JSON.stringify(results[k]).slice(0, 12000);
      payloadBytes += body.length;
      messages.push({ role: "tool", tool_call_id: c.id, content: body });
    });
  }
  return { rounds, chosen, inputTokens, payloadBytes, ms: now() - started, answer: "(gave up)" };
}

// Real question shapes from this system's own history: three NARROW (one kind
// of record — where a specialist should win), one BROAD (where find_client
// should still win), one MULTI-NARROW (three kinds at once).
const QUESTIONS = [
  { q: "when is the hosting for Sree Narayana Mission expiring?", shape: "narrow" },
  { q: "how many service credit hours does Care Corner have left?", shape: "narrow" },
  { q: "who is our contact at Sree Narayana Mission?", shape: "narrow" },
  { q: "give me a complete overview of Sree Narayana Mission", shape: "broad" },
  { q: "check SNM's domain, hosting and SSL, in general terms", shape: "multi-narrow" },
];

const NARROW = new Set(["get_maintenance", "get_service_credits", "get_domains", "get_hosting", "get_ssl", "get_cdn", "get_contacts", "get_websites"]);
const BROAD = new Set(["find_client", "client_360"]);

console.log("DOES DEMOTING find_client GET THE SPECIALISTS USED?");
console.log("═".repeat(78));
console.log(`  model ${MODEL} · the REAL 18-tool array · arm B rewrites 2 descriptions\n`);

const totals = { A: { ms: 0, tok: 0, rounds: 0, bytes: 0, narrow: 0, broad: 0 }, B: { ms: 0, tok: 0, rounds: 0, bytes: 0, narrow: 0, broad: 0 } };

for (const { q, shape } of QUESTIONS) {
  console.log(`  [${shape}] "${q}"`);
  const a = await loop(q, ARM_A);
  const b = await loop(q, ARM_B);
  for (const [arm, r] of [["A", a], ["B", b]]) {
    const t = totals[arm];
    t.ms += r.ms; t.tok += r.inputTokens; t.rounds += r.rounds; t.bytes += r.payloadBytes;
    t.narrow += r.chosen.filter((n) => NARROW.has(n)).length;
    t.broad += r.chosen.filter((n) => BROAD.has(n)).length;
    console.log(
      `     ${arm === "A" ? "NOW " : "NEW "} ${String(r.ms).padStart(6)}ms · ${r.rounds} rounds · ` +
        `${String(r.inputTokens).padStart(6)} in-tok · ${String(Math.round(r.payloadBytes / 1024)).padStart(3)}KB read · ` +
        `tools: ${r.chosen.join(", ") || "(none)"}`
    );
  }
  console.log("");
}

const n = QUESTIONS.length;
const row = (k, t) =>
  `  ${k}  ${String(Math.round(t.ms / n)).padStart(6)}ms · ${(t.rounds / n).toFixed(1)} rounds · ` +
  `${String(Math.round(t.tok / n)).padStart(6)} in-tok · ${String(Math.round(t.bytes / n / 1024)).padStart(3)}KB · ` +
  `${t.narrow} narrow-tool calls, ${t.broad} broad`;

console.log("═".repeat(78));
console.log("  PER QUESTION, AVERAGED");
console.log(row("NOW ", totals.A));
console.log(row("NEW ", totals.B));
console.log("");
console.log(`  Specialist adoption: ${totals.A.narrow} -> ${totals.B.narrow} narrow-tool calls across ${n} questions.`);
console.log(`  Input tokens:        ${Math.round(totals.A.tok / n)} -> ${Math.round(totals.B.tok / n)} per question ` +
  `(${totals.B.tok > totals.A.tok ? "+" : ""}${Math.round(((totals.B.tok - totals.A.tok) / Math.max(1, totals.A.tok)) * 100)}%).`);
console.log(`  Data read:           ${Math.round(totals.A.bytes / n / 1024)}KB -> ${Math.round(totals.B.bytes / n / 1024)}KB per question.`);
console.log("");
console.log("  ONE RUN IS NOT A DECISION. Identical questions have measured 21.9s to 39.5s on");
console.log("  this system, so read the ROUND COUNT and the TOOL CHOICE as the signal and the");
console.log("  milliseconds as an indication. Re-run before acting on a small margin.");
