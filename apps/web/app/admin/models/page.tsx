import { supabaseService } from "@/lib/supabase";
import { ModelsTable } from "./models-table";
import { requireAdmin } from "@/lib/admin/guard";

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
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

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

  // Measured speed, cost and CORRECTNESS per model (0059). Read here rather
  // than threaded through ModelsTable because the requirement is that the
  // figures sit on the same screen as `fallback_order` — the whole point is that
  // the order stops being set from judgement.
  //
  // `error` is checked and shown rather than swallowed: an empty benchmark panel
  // and a broken query look identical, and this project has been caught by that
  // exact equivalence four times (a bad column name returns an error, not
  // partial data).
  const { data: benchmarks, error: benchErr } = await supabase
    .from("v_model_benchmarks")
    .select("*")
    .order("median_latency_ms");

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

      <h2 style={{ fontSize: 18, marginTop: 36, marginBottom: 4 }}>Measured performance</h2>
      <p style={{ color: "#666", marginTop: 0, fontSize: 13, maxWidth: 760, lineHeight: 1.6 }}>
        Every model run against the same nine questions, repeatedly, so the fallback order above can
        be set from evidence rather than from an impression. <strong>Pass rate sits beside speed on
        purpose</strong> — a fast model that answers wrong is not a better model. Refresh with{" "}
        <code>npm run benchmark:models</code>.
      </p>

      {benchErr ? (
        <p style={{ fontSize: 13, color: "#b3541e" }}>
          Could not read the benchmark summary: {benchErr.message}
        </p>
      ) : !benchmarks?.length ? (
        <p style={{ fontSize: 13, color: "#666" }}>
          No benchmarks recorded yet. Run <code>npm run benchmark:models</code> — about $0.30 and
          fifteen minutes for three runs of nine questions per model.
        </p>
      ) : (
        <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%", maxWidth: 860 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "1px solid #ddd" }}>
              <th style={{ padding: "6px 10px 6px 0" }}>Model</th>
              <th style={{ padding: "6px 10px" }}>Runs</th>
              <th style={{ padding: "6px 10px" }}>Median</th>
              <th style={{ padding: "6px 10px" }}>p90</th>
              <th style={{ padding: "6px 10px" }}>Spread</th>
              <th style={{ padding: "6px 10px" }}>Cost/question</th>
              <th style={{ padding: "6px 10px" }}>Correct</th>
              <th style={{ padding: "6px 10px" }}>Last run</th>
            </tr>
          </thead>
          <tbody>
            {benchmarks.map((b) => {
              const rate = Number(b.pass_rate_pct ?? 0);
              return (
                <tr key={b.model_id} style={{ borderBottom: "1px solid #f0f0f0" }}>
                  <td style={{ padding: "6px 10px 6px 0", fontFamily: "monospace" }}>
                    {b.model_id}
                    {b.tier ? <span style={{ color: "#888" }}> ({b.tier})</span> : null}
                  </td>
                  <td style={{ padding: "6px 10px" }}>
                    {b.runs}
                    <span style={{ color: "#888" }}> / {b.scenarios}q</span>
                  </td>
                  <td style={{ padding: "6px 10px" }}>{(b.median_latency_ms / 1000).toFixed(1)}s</td>
                  <td style={{ padding: "6px 10px" }}>{(b.p90_latency_ms / 1000).toFixed(1)}s</td>
                  {/* The spread is here because it is the reason repeats exist:
                      identical questions measured 21s to 51s on 2026-08-17, and a
                      median with no spread beside it invites more confidence than
                      the sample supports. */}
                  <td style={{ padding: "6px 10px", color: "#888" }}>
                    {(b.fastest_ms / 1000).toFixed(0)}–{(b.slowest_ms / 1000).toFixed(0)}s
                  </td>
                  <td style={{ padding: "6px 10px" }}>
                    ${Number(b.median_cost_usd ?? 0).toFixed(4)}
                  </td>
                  <td
                    style={{
                      padding: "6px 10px",
                      // Coloured only when it is NOT 100%. A green tick on every
                      // row trains the eye to skip the column, which is the one
                      // column that must not be skipped.
                      color: rate < 100 ? "#b3541e" : undefined,
                      fontWeight: rate < 100 ? 600 : undefined,
                    }}
                  >
                    {rate}%
                    {rate < 100 ? (
                      <span style={{ fontWeight: 400 }}> — do not promote on speed</span>
                    ) : null}
                  </td>
                  <td style={{ padding: "6px 10px", color: "#888" }}>
                    {b.last_run_at ? String(b.last_run_at).slice(0, 10) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}
