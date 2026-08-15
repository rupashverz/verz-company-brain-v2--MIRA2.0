"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Provider {
  key: string;
  name: string;
  base_url: string | null;
  api_key_env: string | null;
  status: string;
  notes: string | null;
}

interface Model {
  key: string;
  provider_key: string;
  model_id: string;
  name: string | null;
  tier: string | null;
  input_cost_per_mtok: string | number | null;
  output_cost_per_mtok: string | number | null;
  context_tokens: number | null;
  status: string;
  notes: string | null;
  fallback_order: number | null;
  quota_amount: string | number | null;
  quota_unit: string | null;
  quota_window: string | null;
}

type Usage = Record<string, { calls: number; cost: number; unpriced: number; inTok: number; outTok: number }>;

const TIERS = ["cheap", "medium", "strong"] as const;

export function ModelsTable({
  providers,
  models,
  keyPresent,
  usage,
  quota,
  assistants,
  totals,
}: {
  providers: Provider[];
  models: Model[];
  keyPresent: Record<string, boolean>;
  usage: Usage;
  quota: Record<string, { used: number; pct: number; unit: string; windowStart: string } | null>;
  assistants: { key: string; name: string; model_profile: string | null; spend_cap_usd: number | null; rate_limit_per_hour: number | null; spend_cap_action: string | null }[];
  totals: { cost: number; calls: number; unpriced: number };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ providerKey: providers[0]?.key ?? "", modelId: "", name: "", inCost: "", outCost: "" });

  async function send(body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setError(null);
    try {
      const res = await fetch("/api/admin/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 36, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "#666", fontSize: 13, marginTop: 0, maxWidth: 760, lineHeight: 1.6 };
  const cell: React.CSSProperties = { padding: "9px 12px", borderTop: "1px solid #eee", fontSize: 13 };
  const th: React.CSSProperties = { textAlign: "left", padding: "6px 12px", fontSize: 12, color: "#666", fontWeight: 500 };
  const money = (n: number) => (n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

  return (
    <>
      {error && <div style={{ color: "#b00", fontSize: 13, margin: "12px 0" }}>{error}</div>}

      {/* ---- Spend ---- */}
      <div style={{ display: "flex", gap: 12, marginTop: 22, flexWrap: "wrap" }}>
        {[
          { label: "Spent, last 1000 answers", value: money(totals.cost) },
          { label: "Answers", value: totals.calls },
          ...(totals.unpriced
            ? [{ label: "Unpriced calls", value: totals.unpriced, warn: true }]
            : []),
        ].map((s) => (
          <div key={s.label} style={{ border: "1px solid #e5e5e5", borderRadius: 6, padding: "12px 16px", minWidth: 160 }}>
            <div style={{ fontSize: 20, fontWeight: 600, color: s.warn ? "#c80" : undefined }}>{s.value}</div>
            <div style={{ fontSize: 12, color: "#666", marginTop: 2 }}>{s.label}</div>
          </div>
        ))}
      </div>
      {totals.unpriced > 0 && (
        <p style={{ ...sub, marginTop: 10, color: "#c80" }}>
          {totals.unpriced} answers came from a model with no prices set, so they contribute nothing to
          that total — it is an undercount, not a bill. Set prices below to fix it.
        </p>
      )}

      {/* ---- Providers ---- */}
      <h2 style={h2}>Providers</h2>
      <p style={sub}>
        The database stores the <strong>name</strong> of the environment variable holding each key,
        never the key. This screen can tell you whether one is present; it cannot show you its value,
        and neither can anything that reads a database backup.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 940 }}>
        <thead>
          <tr>{["Provider", "Endpoint", "Key", "Status", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {providers.map((p) => (
            <tr key={p.key}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <strong>{p.name}</strong>
                {p.notes && <div style={{ color: "#888", fontSize: 11, maxWidth: 340, lineHeight: 1.5 }}>{p.notes}</div>}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>{p.base_url}</td>
              <td style={cell}>
                {keyPresent[p.key] ? (
                  <span style={{ color: "#0a7" }} title={`${p.api_key_env} is set`}>present</span>
                ) : (
                  <span style={{ color: "#b00" }} title={`${p.api_key_env} is not set in this environment`}>missing</span>
                )}
                <div style={{ color: "#aaa", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>{p.api_key_env}</div>
              </td>
              <td style={{ ...cell, color: p.status === "active" ? "#0a7" : "#999" }}>{p.status}</td>
              <td style={cell}>
                <button
                  disabled={busy === p.key}
                  onClick={() => send({ action: "toggle_provider", providerKey: p.key }, p.key)}
                  style={{ fontSize: 12, padding: "3px 12px", borderRadius: 4, border: "1px solid #ddd", background: "#fff", cursor: "pointer" }}
                >
                  {busy === p.key ? "…" : p.status === "active" ? "Disable" : "Enable"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ---- Models ---- */}
      <h2 style={h2}>Models</h2>
      <p style={sub}>
        A tier is how work is routed: <strong>cheap</strong> for classification and extraction,{" "}
        <strong>medium</strong> for the question loop, <strong>strong</strong> for multi-step
        investigation. Only one active model may hold a tier — the database enforces it, because two
        would make which one answers depend on row order.
      </p>
      <p style={{ ...sub, marginTop: 10 }}>
        A tier can hold <strong>several</strong> models. <em>Order</em> is the failover chain — 1 is
        the first choice, and when it passes its quota warning the next one takes over
        automatically, between questions rather than mid-answer. A model with no order is never
        auto-selected, which is what registering one to benchmark should look like.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 1180 }}>
        <thead>
          <tr>{["Model", "Tier", "Order", "Quota", "Used", "$/Mtok in", "$/Mtok out", "Calls", "Cost", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {models.map((m) => {
            const u = usage[m.model_id];
            const q = quota[m.model_id];
            const priced = m.input_cost_per_mtok != null && m.output_cost_per_mtok != null;
            return (
              <tr key={m.key}>
                <td style={{ ...cell, paddingLeft: 0 }}>
                  <strong>{m.name ?? m.key}</strong>
                  {m.status !== "active" && <span style={{ marginLeft: 6, fontSize: 11, color: "#999" }}>inactive</span>}
                  <div style={{ color: "#888", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>{m.model_id}</div>
                  {m.notes && <div style={{ color: "#999", fontSize: 11, maxWidth: 320, lineHeight: 1.5 }}>{m.notes}</div>}
                </td>
                <td style={cell}>
                  <select
                    value={m.tier ?? ""}
                    disabled={busy === m.key}
                    onChange={(e) => send({ action: "set_tier", modelKey: m.key, tier: e.target.value || null }, m.key)}
                    style={{ fontSize: 13, padding: "3px 6px" }}
                  >
                    <option value="">— not routed —</option>
                    {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </td>
                <td style={cell}>
                  <input
                    defaultValue={m.fallback_order ?? ""}
                    placeholder="—"
                    disabled={busy === m.key}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== String(m.fallback_order ?? "")) {
                        send({ action: "set_order", modelKey: m.key, value: v || null }, m.key);
                      }
                    }}
                    title="Position in this tier's failover chain. Blank means never auto-selected."
                    style={{ width: 38, fontSize: 12, padding: "3px 6px", border: "1px solid #ddd", borderRadius: 3 }}
                  />
                </td>

                <td style={cell}>
                  <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <input
                      defaultValue={m.quota_amount != null ? String(m.quota_amount) : ""}
                      placeholder="none"
                      disabled={busy === m.key}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (m.quota_amount != null ? String(m.quota_amount) : "")) {
                          send({ action: "set_quota", modelKey: m.key, field: "quota_amount", value: v || null }, m.key);
                        }
                      }}
                      style={{ width: 78, fontSize: 12, padding: "3px 6px", border: "1px solid #ddd", borderRadius: 3 }}
                    />
                    <select
                      value={m.quota_unit ?? ""}
                      disabled={busy === m.key}
                      onChange={(e) => send({ action: "set_quota", modelKey: m.key, field: "quota_unit", value: e.target.value || null }, m.key)}
                      style={{ fontSize: 11, padding: "2px" }}
                    >
                      <option value="">unit</option>
                      <option value="tokens">tokens</option>
                      <option value="requests">requests</option>
                      <option value="usd">$</option>
                    </select>
                  </div>
                  <select
                    value={m.quota_window ?? ""}
                    disabled={busy === m.key}
                    onChange={(e) => send({ action: "set_quota", modelKey: m.key, field: "quota_window", value: e.target.value || null }, m.key)}
                    style={{ fontSize: 11, padding: "2px", marginTop: 3, width: "100%" }}
                  >
                    <option value="">refills…</option>
                    <option value="rolling_4h">every 4 hours</option>
                    <option value="rolling_24h">every 24 hours</option>
                    <option value="daily">daily (SGT)</option>
                    <option value="monthly">monthly (SGT)</option>
                    <option value="none">never (prepaid)</option>
                  </select>
                </td>

                <td style={cell}>
                  {q ? (
                    <>
                      <div style={{ color: q.pct >= 90 ? "#b00" : q.pct >= 70 ? "#c80" : "#0a7", fontWeight: 500 }}>
                        {q.pct.toFixed(0)}%
                      </div>
                      <div style={{ color: "#999", fontSize: 11 }}>
                        {q.unit === "usd" ? `$${q.used.toFixed(2)}` : q.used.toLocaleString()} used
                      </div>
                      {q.pct >= 90 && (
                        <div style={{ color: "#b00", fontSize: 10 }}>failing over</div>
                      )}
                    </>
                  ) : (
                    <span style={{ color: "#bbb", fontSize: 11 }}>unmetered</span>
                  )}
                </td>

                {(["input_cost_per_mtok", "output_cost_per_mtok"] as const).map((f) => (
                  <td key={f} style={cell}>
                    <input
                      defaultValue={m[f] != null ? String(m[f]) : ""}
                      placeholder="—"
                      disabled={busy === m.key}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        const current = m[f] != null ? String(m[f]) : "";
                        if (v !== current) send({ action: "set_price", modelKey: m.key, field: f, value: v || null }, m.key);
                      }}
                      style={{ width: 70, fontSize: 12, padding: "3px 6px", border: "1px solid #ddd", borderRadius: 3 }}
                    />
                  </td>
                ))}
                <td style={{ ...cell, color: "#666" }}>
                  {u ? (
                    <>
                      {u.calls}
                      <div style={{ fontSize: 11, color: "#999" }}>
                        {(u.inTok / 1000).toFixed(0)}k in · {(u.outTok / 1000).toFixed(0)}k out
                      </div>
                    </>
                  ) : (
                    <span style={{ color: "#bbb" }}>never</span>
                  )}
                </td>
                <td style={{ ...cell, color: priced ? "#666" : "#c80" }}>
                  {u ? (priced ? money(u.cost) : "unpriced") : "—"}
                </td>
                <td style={cell}>
                  <button
                    disabled={busy === m.key}
                    onClick={() => send({ action: "toggle_model", modelKey: m.key }, m.key)}
                    style={{ fontSize: 12, padding: "3px 12px", borderRadius: 4, border: "1px solid #ddd", background: "#fff", cursor: "pointer" }}
                  >
                    {busy === m.key ? "…" : m.status === "active" ? "Disable" : "Enable"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send({ action: "add_model", ...draft }, "add");
            setDraft({ providerKey: providers[0]?.key ?? "", modelId: "", name: "", inCost: "", outCost: "" });
            setAdding(false);
          }}
          style={{ marginTop: 14, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}
        >
          <select value={draft.providerKey} onChange={(e) => setDraft({ ...draft, providerKey: e.target.value })} style={{ fontSize: 13, padding: "5px" }}>
            {providers.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
          <input required value={draft.modelId} onChange={(e) => setDraft({ ...draft, modelId: e.target.value })} placeholder="model id, e.g. claude-sonnet-5" style={{ fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4, width: 210 }} />
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="display name" style={{ fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4, width: 140 }} />
          <input value={draft.inCost} onChange={(e) => setDraft({ ...draft, inCost: e.target.value })} placeholder="$/Mtok in" style={{ fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4, width: 90 }} />
          <input value={draft.outCost} onChange={(e) => setDraft({ ...draft, outCost: e.target.value })} placeholder="$/Mtok out" style={{ fontSize: 13, padding: "5px 8px", border: "1px solid #ddd", borderRadius: 4, width: 90 }} />
          <button type="submit" disabled={busy === "add"} style={{ fontSize: 13, padding: "5px 14px", borderRadius: 4, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}>Add</button>
          <button type="button" onClick={() => setAdding(false)} style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 13 }}>Cancel</button>
        </form>
      ) : (
        <button onClick={() => setAdding(true)} style={{ marginTop: 14, border: "1px solid #ddd", background: "#fafafa", borderRadius: 6, padding: "6px 14px", fontSize: 13, cursor: "pointer" }}>
          + Register a model
        </button>
      )}
      <p style={{ ...sub, marginTop: 10, fontSize: 12 }}>
        Registering a model does not route traffic to it — leave the tier as{" "}
        <em>not routed</em> to benchmark it first. That is what the tier column is for.
      </p>

      {/* ---- Limits ---- */}
      <h2 style={h2}>Limits</h2>
      <p style={sub}>
        Two different controls. The <strong>rate limit</strong> is a runaway-loop detector — nobody
        types sixty questions an hour, so tripping it means something is retrying, and it refuses.
        The <strong>spend cap</strong> is a business decision: whether to refuse everyone, or just
        say something and carry on, depends on whether you would rather over-spend or under-serve.
        It defaults to <em>alert</em> for that reason — a cap that silently switches MIRA off
        mid-morning, with nobody having agreed to it, is worse than a bill.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12, maxWidth: 820 }}>
        <thead>
          <tr>{["Assistant", "Questions/hour", "Daily cap", "At the cap", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {assistants.map((a) => (
            <tr key={a.key}>
              <td style={{ ...cell, paddingLeft: 0, fontWeight: 500 }}>{a.name}</td>
              <td style={cell}>
                <input
                  defaultValue={a.rate_limit_per_hour ?? 60}
                  disabled={busy === a.key}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v !== String(a.rate_limit_per_hour ?? 60)) {
                      send({ action: "set_limit", assistantKey: a.key, field: "rate_limit_per_hour", value: v }, a.key);
                    }
                  }}
                  style={{ width: 60, fontSize: 12, padding: "3px 6px", border: "1px solid #ddd", borderRadius: 3 }}
                />
              </td>
              <td style={cell}>
                <input
                  defaultValue={a.spend_cap_usd != null ? String(a.spend_cap_usd) : ""}
                  placeholder="no cap"
                  disabled={busy === a.key}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    const cur = a.spend_cap_usd != null ? String(a.spend_cap_usd) : "";
                    if (v !== cur) {
                      send({ action: "set_limit", assistantKey: a.key, field: "spend_cap_usd", value: v || null }, a.key);
                    }
                  }}
                  style={{ width: 80, fontSize: 12, padding: "3px 6px", border: "1px solid #ddd", borderRadius: 3 }}
                />
              </td>
              <td style={cell}>
                <select
                  value={a.spend_cap_action ?? "alert"}
                  disabled={busy === a.key}
                  onChange={(e) => send({ action: "set_limit", assistantKey: a.key, field: "spend_cap_action", value: e.target.value }, a.key)}
                  style={{ fontSize: 12, padding: "3px 6px" }}
                >
                  <option value="alert">log it, keep answering</option>
                  <option value="refuse">stop answering</option>
                </select>
              </td>
              <td style={{ ...cell, color: "#888", fontSize: 11 }}>
                {a.spend_cap_usd == null
                  ? "no cap set — the rate limit still applies"
                  : a.spend_cap_action === "refuse"
                    ? "MIRA stops until midnight (Singapore)"
                    : "answers anyway, logged loudly"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ ...sub, marginTop: 10, fontSize: 12 }}>
        Super admins and machine callers are exempt from the rate limit — locking out the
        administrator is the one failure an access system must not have, and the eval suite fires
        twenty-five questions in a few minutes. Machine callers are <em>not</em> exempt from the
        spend cap: a service in a loop is exactly the runaway it exists for.
      </p>
    </>
  );
}
