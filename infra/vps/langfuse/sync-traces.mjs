/**
 * Copy answered questions out of Supabase and into Langfuse. Roadmap 16.D.3.
 *
 *   docker compose run --rm trace-sync
 *
 * ── WHY A PULL JOB AND NOT THE LANGFUSE SDK IN THE REASONER ────────────────
 *
 * The obvious design is to call Langfuse from `reasoner.ts` as each question
 * is answered. It cannot work here, and the reason is structural rather than a
 * preference: **the reasoner runs on Vercel and this Langfuse binds
 * 127.0.0.1 on the VPS.** Vercel cannot reach it.
 *
 * The alternative would be to publish Langfuse on the public internet so a
 * serverless function could post to it. That is precisely the decision this
 * host has open and unmade (16.D.5.10), on a box with no firewall running
 * somebody else's production — and Langfuse would hold every question anyone
 * has asked MIRA, so it is the last thing to expose casually.
 *
 * So the flow is inverted. Everything Langfuse would have been told is already
 * written to Supabase — `ai_conversations` has the question, answer, model,
 * cost and latency; `tool_calls` has the path taken. This job reads that and
 * pushes it in from inside the network. Nothing new is exposed, the reasoner
 * gains no dependency on an observability tool being up, and a Langfuse outage
 * cannot slow down or fail a real answer.
 *
 * The cost of the inversion, stated plainly: traces are **minutes late rather
 * than live**, and the job runs hourly. For "what happened on that question
 * yesterday", which is what 16.D.3 asked for, that is not a limitation.
 *
 * ── IDEMPOTENT BY CONSTRUCTION, NOT BY WATERMARK ───────────────────────────
 *
 * The trace id IS the conversation id. Langfuse upserts on id, so re-sending a
 * conversation overwrites itself rather than duplicating. That makes the time
 * window an optimisation instead of a correctness mechanism — a missed run,
 * an overlapping run, or a re-run after a crash all converge on the same
 * result, and there is no watermark file whose loss silently means "start
 * again from nothing" or "skip a day".
 *
 * This repository has paid twice for state that could drift from the thing it
 * described. Deriving nothing and overwriting everything in the window is
 * cheaper than keeping a pointer honest.
 */

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const LF_HOST = process.env.LANGFUSE_HOST ?? "http://langfuse-server:3000";
const LF_PUBLIC = process.env.LANGFUSE_INIT_PROJECT_PUBLIC_KEY;
const LF_SECRET = process.env.LANGFUSE_INIT_PROJECT_SECRET_KEY;
const DAYS = Number(process.env.TRACE_SYNC_DAYS ?? 2);

for (const [name, v] of Object.entries({
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SUPABASE_KEY,
  LANGFUSE_INIT_PROJECT_PUBLIC_KEY: LF_PUBLIC,
  LANGFUSE_INIT_PROJECT_SECRET_KEY: LF_SECRET,
})) {
  if (!v) {
    console.error(`Missing ${name}`);
    process.exit(1);
  }
}

const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
const sb = async (path) => {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${SUPABASE_KEY}` },
  });
  if (!r.ok) throw new Error(`supabase ${path.slice(0, 40)}: HTTP ${r.status}`);
  return r.json();
};

/**
 * Paginated, always. A plain PostgREST select stops at 1,000 rows with no
 * error, and a trace sync that silently stopped at a thousand would look like
 * a working sync with a quiet day.
 */
async function fetchAll(table, select, filter) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const page = await sb(`${table}?select=${select}&${filter}&limit=1000&offset=${from}`);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

const conversations = await fetchAll(
  "ai_conversations",
  "id,created_at,question,answer,model_used,provider_key,tier,latency_ms,cost_usd,rating,source,channel_key,input_tokens,output_tokens",
  `created_at=gte.${since}&order=created_at.asc`
);

if (!conversations.length) {
  console.log(`No conversations in the last ${DAYS} day(s). Nothing to sync.`);
  process.exit(0);
}

const ids = conversations.map((c) => c.id);
const toolCalls = [];
// `in.()` has a URL-length ceiling, so the ids go in batches. 200 keeps the
// query well under it even with UUIDs.
for (let i = 0; i < ids.length; i += 200) {
  const batch = ids.slice(i, i + 200);
  toolCalls.push(
    ...(await sb(
      `tool_calls?select=id,conversation_id,tool_name,arguments,result_rows,duration_ms,error,created_at` +
        `&conversation_id=in.(${batch.join(",")})&order=created_at.asc&limit=1000`
    ))
  );
}
const callsByConv = new Map();
for (const t of toolCalls) {
  if (!t.conversation_id) continue;
  if (!callsByConv.has(t.conversation_id)) callsByConv.set(t.conversation_id, []);
  callsByConv.get(t.conversation_id).push(t);
}

const events = [];
let n = 0;
for (const c of conversations) {
  const start = new Date(c.created_at);
  const end = new Date(start.getTime() + (c.latency_ms ?? 0));
  events.push({
    id: `t-${c.id}`,
    type: "trace-create",
    timestamp: start.toISOString(),
    body: {
      // THE CONVERSATION ID, which is what makes re-running safe.
      id: c.id,
      name: c.source === "human" ? "question" : `question (${c.source ?? "unknown"})`,
      timestamp: start.toISOString(),
      input: c.question ?? null,
      output: c.answer ?? null,
      // `source` is a tag rather than only a field so the Langfuse UI can
      // filter human traffic from eval and machine runs in one click — the
      // distinction that made the adoption figure wrong when it was inferred
      // from the channel instead.
      tags: [c.source, c.channel_key, c.tier].filter(Boolean),
      metadata: {
        model: c.model_used,
        provider: c.provider_key,
        tier: c.tier,
        latency_ms: c.latency_ms,
        cost_usd: c.cost_usd,
        rating: c.rating,
        input_tokens: c.input_tokens,
        output_tokens: c.output_tokens,
      },
    },
  });

  // The model call itself, so cost and tokens land on Langfuse's own
  // generation view rather than only in metadata.
  events.push({
    id: `g-${c.id}`,
    type: "generation-create",
    timestamp: start.toISOString(),
    body: {
      id: `gen-${c.id}`,
      traceId: c.id,
      name: c.model_used ?? "unknown-model",
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      model: c.model_used ?? undefined,
      usage:
        c.input_tokens != null || c.output_tokens != null
          ? { input: c.input_tokens ?? 0, output: c.output_tokens ?? 0, unit: "TOKENS" }
          : undefined,
      // Langfuse would otherwise price this itself from its own model table
      // and disagree with `computeCost`. One number, ours, which is the same
      // rule the roadmap applies to every other figure in this system.
      ...(c.cost_usd != null ? { costDetails: { total: Number(c.cost_usd) } } : {}),
    },
  });

  for (const t of callsByConv.get(c.id) ?? []) {
    const ts = new Date(t.created_at);
    events.push({
      id: `s-${t.id}`,
      type: "span-create",
      timestamp: ts.toISOString(),
      body: {
        id: `span-${t.id}`,
        traceId: c.id,
        name: t.tool_name ?? "tool",
        startTime: ts.toISOString(),
        endTime: new Date(ts.getTime() + (t.duration_ms ?? 0)).toISOString(),
        input: t.arguments ?? null,
        // `result_rows` is the most diagnostic column in tool_calls — a tool
        // that errored and a tool that returned nothing look identical from
        // the answer and are different problems. Both are carried, separately.
        output: { result_rows: t.result_rows, error: t.error ?? null },
        level: t.error ? "ERROR" : "DEFAULT",
        statusMessage: t.error ?? undefined,
      },
    });
  }
  n++;
}

const auth = Buffer.from(`${LF_PUBLIC}:${LF_SECRET}`).toString("base64");
let sent = 0;
let failed = 0;
// Batched. The ingestion endpoint takes many events per call, and one request
// per event would be thousands of round trips for a busy day.
for (let i = 0; i < events.length; i += 100) {
  const batch = events.slice(i, i + 100);
  const r = await fetch(`${LF_HOST}/api/public/ingestion`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
    body: JSON.stringify({ batch }),
  });
  const body = await r.json().catch(() => ({}));
  // 207 is the success shape: per-event results, not a single verdict. A
  // partial failure inside a 207 is still a failure and must be counted, or
  // this job reports a clean run while dropping traces.
  const errs = Array.isArray(body.errors) ? body.errors : [];
  sent += (body.successes ?? []).length;
  failed += errs.length;
  if (errs.length) console.error(`  ${errs.length} event(s) rejected:`, JSON.stringify(errs[0]).slice(0, 200));
  if (!r.ok && r.status !== 207) {
    console.error(`ingestion HTTP ${r.status}: ${JSON.stringify(body).slice(0, 200)}`);
    process.exit(1);
  }
}

console.log(
  `${n} conversation(s), ${toolCalls.length} tool call(s) -> ${sent} event(s) accepted` +
    (failed ? `, ${failed} REJECTED` : "")
);
if (failed) process.exit(1);
