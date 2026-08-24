#!/usr/bin/env node
/**
 * 16.C.1 — sample real, already-answered questions to replay through a
 * candidate reasoner/model config. READ-ONLY, writes nothing.
 *
 *   node scripts/shadow-sample.mjs                    # what WOULD be sampled
 *   node scripts/shadow-sample.mjs --limit 10 --source any
 *
 * ── WHY human-only, MOST-RECENT-FIRST, BY DEFAULT ───────────────────────────
 *
 * corpus-measure.mjs's own numbers: 85.3% of ai_conversations is 'machine'
 * traffic (crons, verification curls) and 4.5% is our own eval runs. A shadow
 * runner exists to answer "would a REAL asker's answer have changed" — a
 * machine-asked question was never read by anyone, so replaying it proves
 * nothing about that. `--source any` is available for volume, but the default
 * is the 10.2% that a person actually typed.
 *
 * Most-recent-first, not random: this harness has no equivalent of 16.A.2's
 * sampled `tool_calls.result_payload`, so it cannot replay a question against
 * exactly the data the first run saw (see evals/shadow-run.mjs's header for
 * why that mechanism cannot be reused here without touching the Reasoner
 * interface, which is out of scope for this lane). Every day between the
 * historical answer and this replay is a day the database could have moved
 * for a reason that has nothing to do with the candidate — a renewal
 * processed, a client merged. Sampling recent conversations first is the only
 * lever this harness has to shrink that window; it does not close it, and
 * evals/shadow-run.mjs says so again where the confound actually bites.
 *
 * ── THE FILTER, AND WHY EACH PART IS THERE ──────────────────────────────────
 *
 * Excluded: model_used starting 'static:' (the introduction fast path, no
 * model ran — app/api/brain/ask/route.ts sets exactly 'static:introduction'),
 * 'cache:hit' (CACHE_HIT_MODEL, lib/brain/answer-cache.ts — no model ran
 * either), 'deadline:exceeded' (a spent budget, reasoner-conformance.mjs
 * section 6b's signal — there is no real answer to diff against). Same
 * predicate reasoner-conformance.mjs's section 6 already applies for the same
 * reason, kept local rather than imported because that file is read-only
 * precedent for this lane, not a shared module.
 */
import { loadEnvLocal, v2Client, selectAll } from "./corpus-measure.mjs";

const NON_ANSWER_MODELS = new Set(["cache:hit", "deadline:exceeded"]);

export function wasModelServed(modelUsed) {
  const m = String(modelUsed ?? "");
  return Boolean(m) && !m.startsWith("static:") && !NON_ANSWER_MODELS.has(m);
}

/**
 * The bounded sample plus everything needed to replay and diff it:
 * the historical tools called (from tool_calls — always populated, unlike
 * the 5%-sampled result_payload) and the asker's identity, so a caller can
 * choose to reproduce their capability regime on the shadow call.
 */
export async function sampleHistoricalConversations(sb, opts = {}) {
  const limit = Math.max(1, Math.min(50, opts.limit ?? 6));
  const source = opts.source ?? "human"; // 'human' | 'any'

  const convs = await selectAll(
    sb,
    "ai_conversations",
    "id, question, answer, tier, model_used, reasoner_key, provider_key, prompt_version_id, " +
      "requested_by_employee_id, client_id, source, channel_key, created_at, cost_usd",
    "created_at"
  );

  let pool = convs.filter((c) => wasModelServed(c.model_used) && String(c.answer ?? "").trim().length > 0);
  if (source !== "any") pool = pool.filter((c) => c.source === source);

  pool.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  const picked = pool.slice(0, limit);

  const employeeIds = [...new Set(picked.map((c) => c.requested_by_employee_id).filter(Boolean))];
  const employeeById = new Map();
  if (employeeIds.length) {
    const { data, error } = await sb
      .from("employees")
      .select("id, email, role_key, active")
      .in("id", employeeIds);
    if (error) throw new Error(`employees: ${error.message}`);
    for (const e of data ?? []) employeeById.set(e.id, e);
  }

  const ids = picked.map((c) => c.id);
  const toolsByConv = new Map();
  if (ids.length) {
    const { data, error } = await sb
      .from("tool_calls")
      .select("conversation_id, tool_name, ok, result_rows")
      .in("conversation_id", ids);
    if (error) throw new Error(`tool_calls: ${error.message}`);
    for (const t of data ?? []) {
      if (!toolsByConv.has(t.conversation_id)) toolsByConv.set(t.conversation_id, []);
      toolsByConv.get(t.conversation_id).push(t);
    }
  }

  return {
    poolSize: pool.length,
    totalConversations: convs.length,
    source,
    items: picked.map((c) => ({
      id: c.id,
      question: c.question,
      answer: c.answer,
      tier: c.tier,
      modelUsed: c.model_used,
      reasonerKey: c.reasoner_key,
      providerKey: c.provider_key,
      promptVersionId: c.prompt_version_id,
      clientId: c.client_id,
      createdAt: c.created_at,
      costUsd: c.cost_usd,
      asker: employeeById.get(c.requested_by_employee_id) ?? null,
      tools: (toolsByConv.get(c.id) ?? []).map((t) => t.tool_name),
      toolRows: toolsByConv.get(c.id) ?? [],
    })),
  };
}

// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i === -1 ? d : argv[i + 1] ?? d;
  };

  const env = loadEnvLocal();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log("No Supabase credentials in .env.local — nothing to sample. Not an error (CI has none).");
    return;
  }
  const sb = v2Client(env);

  const limit = Number(flag("limit", 6));
  const source = flag("source", "human");
  const sample = await sampleHistoricalConversations(sb, { limit, source });

  console.log(`\nshadow-sample — ${sample.items.length} of ${sample.poolSize} eligible (source=${source}), ${sample.totalConversations} conversations total\n`);
  for (const it of sample.items) {
    const asker = it.asker ? `${it.asker.email} (${it.asker.role_key ?? "no role"})` : "(no employee on record)";
    console.log(
      `  ${it.createdAt.slice(0, 16)}  tier=${String(it.tier ?? "?").padEnd(6)} $${Number(it.costUsd ?? 0).toFixed(4)}  ${it.question.slice(0, 70)}`
    );
    console.log(`      asker: ${asker}  tools: [${it.tools.join(", ") || "none"}]`);
  }
  console.log("");
}

import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
