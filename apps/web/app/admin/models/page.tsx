import { supabaseService } from "@/lib/supabase";
import { ModelsTable } from "./models-table";

export const dynamic = "force-dynamic";

/**
 * Models & providers — Rupash: "including adding Models, agents etc."
 *
 * Three things live here, and the third is the one that makes the other two
 * worth having:
 *
 *   PROVIDERS   who we can call, and whether their key is actually present
 *   MODELS      which model serves cheap / medium / strong, editable
 *   SPEND       what has actually been spent, measured from real token counts
 *
 * Until migration 0038 the reasoner reported token usage on every call and the
 * ask route threw it away, so any cost figure here would have been an estimate
 * dressed up as a number. Now it is arithmetic on recorded facts, and a model
 * with no prices set reads "unpriced" rather than quietly contributing zero.
 */
export default async function ModelsPage() {
  const supabase = supabaseService();

  const [{ data: providers }, { data: models }, { data: spend }, { data: assistants }] =
    await Promise.all([
      supabase.from("model_providers").select("*").order("key"),
      supabase.from("models").select("*").order("tier", { nullsFirst: false }),
      supabase
        .from("ai_conversations")
        .select("model_used, cost_usd, input_tokens, output_tokens, created_at")
        .not("model_used", "is", null)
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase.from("assistants").select("key, name, model_profile, spend_cap_usd, rate_limit_per_hour, spend_cap_action"),
    ]);

  // Whether each provider's key is PRESENT. Never its value — the env var name
  // is all the database holds, deliberately (see 0038).
  const keyPresent: Record<string, boolean> = {};
  for (const p of providers ?? []) {
    keyPresent[p.key] = Boolean(p.api_key_env && process.env[p.api_key_env]);
  }

  // Roll up spend per model from the recorded rows.
  const usage: Record<string, { calls: number; cost: number; unpriced: number; inTok: number; outTok: number }> = {};
  for (const c of spend ?? []) {
    const m = c.model_used as string;
    const u = (usage[m] ??= { calls: 0, cost: 0, unpriced: 0, inTok: 0, outTok: 0 });
    u.calls++;
    if (c.cost_usd == null) u.unpriced++;
    else u.cost += Number(c.cost_usd);
    u.inTok += c.input_tokens ?? 0;
    u.outTok += c.output_tokens ?? 0;
  }

  const totalCost = Object.values(usage).reduce((a, u) => a + u.cost, 0);
  const totalCalls = Object.values(usage).reduce((a, u) => a + u.calls, 0);
  const totalUnpriced = Object.values(usage).reduce((a, u) => a + u.unpriced, 0);

  // Quota consumption per model, measured inside each model's OWN window — a
  // 4-hourly subscription and a never-refilling prepaid bundle are counted over
  // completely different spans, so one shared "today" figure would be wrong for
  // both. Computed by the same function the failover uses, so the screen cannot
  // show one thing while the router decides another.
  const quota: Record<string, { used: number; pct: number; unit: string; windowStart: string } | null> = {};
  for (const m of models ?? []) {
    if (m.quota_amount == null || !m.quota_unit) {
      quota[m.model_id] = null;
      continue;
    }
    const { data } = await supabase.rpc("model_usage", { p_model_id: m.model_id });
    const row = Array.isArray(data) ? data[0] : data;
    const used =
      m.quota_unit === "tokens"
        ? Number(row?.used_tokens ?? 0)
        : m.quota_unit === "requests"
          ? Number(row?.used_requests ?? 0)
          : Number(row?.used_usd ?? 0);
    quota[m.model_id] = {
      used,
      pct: (used / Number(m.quota_amount)) * 100,
      unit: m.quota_unit,
      windowStart: row?.window_start ?? "",
    };
  }

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Models &amp; providers</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 760, lineHeight: 1.6 }}>
        Which model answers which kind of question, and what it costs. Changing a tier here takes
        effect within a minute — no deploy. The versions in the code stay as the floor, so an
        unfinished edit cannot leave MIRA with no model to call.
      </p>

      <ModelsTable
        providers={providers ?? []}
        models={models ?? []}
        keyPresent={keyPresent}
        usage={usage}
        quota={quota}
        assistants={assistants ?? []}
        totals={{ cost: totalCost, calls: totalCalls, unpriced: totalUnpriced }}
      />
    </>
  );
}
