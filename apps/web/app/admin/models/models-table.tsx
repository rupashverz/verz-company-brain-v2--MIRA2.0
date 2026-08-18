"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { AlertTriangle, Plus } from "lucide-react";
import { cn } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SectionHeader } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { TableWrap, Table, THead, TBody, TR, TH, TD, Input, Select } from "@/components/ui/table";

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
  assistants: {
    key: string;
    name: string;
    model_profile: string | null;
    spend_cap_usd: number | null;
    rate_limit_per_hour: number | null;
    spend_cap_action: string | null;
  }[];
  totals: { cost: number; calls: number; unpriced: number };
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({
    providerKey: providers[0]?.key ?? "",
    modelId: "",
    name: "",
    inCost: "",
    outCost: "",
  });

  async function send(body: Record<string, unknown>, tag: string, done?: string) {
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
      if (done) toast.success(done);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  const money = (n: number) => (n < 0.01 && n > 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

  return (
    <>
      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ---- Spend ---- */}
      <StatRow className="mt-5">
        <Stat value={money(totals.cost)} label="spent, last 1000 answers" />
        <Stat value={totals.calls.toLocaleString()} label="answers" />
        {totals.unpriced > 0 && (
          <Stat
            value={totals.unpriced}
            label="unpriced calls"
            tone="warning"
            note="They contribute nothing to the total beside them, so it is an undercount rather than a bill. Set prices below to fix it."
          />
        )}
      </StatRow>

      {/* ---- Providers ---- */}
      <SectionHeader
        title="Providers"
        description={
          <>
            The database stores the <strong className="text-foreground">name</strong> of the
            environment variable holding each key, never the key. This screen can tell you whether one
            is present; it cannot show you its value, and neither can anything that reads a database
            backup.
          </>
        }
      />
      <TableWrap>
        <Table>
          <THead>
            <tr>
              {["Provider", "Endpoint", "Key", "Status", ""].map((h, i) => (
                <TH key={i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {providers.map((p) => (
              <TR key={p.key}>
                <TD>
                  <div className="font-medium">{p.name}</div>
                  {p.notes && (
                    <p className="mt-0.5 max-w-[340px] text-[11px] leading-relaxed text-muted-foreground">
                      {p.notes}
                    </p>
                  )}
                </TD>
                <TD className="font-mono text-[11px] text-muted-foreground">{p.base_url}</TD>
                <TD>
                  {keyPresent[p.key] ? (
                    <Badge tone="success" title={`${p.api_key_env} is set`}>
                      present
                    </Badge>
                  ) : (
                    <Badge tone="danger" title={`${p.api_key_env} is not set in this environment`}>
                      missing
                    </Badge>
                  )}
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground/70">
                    {p.api_key_env}
                  </div>
                </TD>
                <TD>
                  <Badge tone={p.status === "active" ? "success" : "neutral"}>{p.status}</Badge>
                </TD>
                <TD>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === p.key}
                    onClick={() =>
                      send(
                        { action: "toggle_provider", providerKey: p.key },
                        p.key,
                        `${p.name} ${p.status === "active" ? "disabled" : "enabled"}`
                      )
                    }
                  >
                    {busy === p.key ? "…" : p.status === "active" ? "Disable" : "Enable"}
                  </Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>

      {/* ---- Models ---- */}
      <SectionHeader
        title="Models"
        description={
          <>
            A tier is how work is routed: <strong className="text-foreground">cheap</strong> for
            classification and extraction, <strong className="text-foreground">medium</strong> for the
            question loop, <strong className="text-foreground">strong</strong> for multi-step
            investigation. Only one active model may hold a tier — the database enforces it, because
            two would make which one answers depend on row order. A tier can hold several models, and{" "}
            <em>order</em> is the failover chain: 1 is the first choice, and when it passes its quota
            warning the next takes over between questions rather than mid-answer. A model with no
            order is never auto-selected, which is what registering one to benchmark should look like.
          </>
        }
      />
      <TableWrap>
        <Table>
          <THead>
            <tr>
              {["Model", "Tier", "Order", "Quota", "Used", "$/Mtok in", "$/Mtok out", "Calls", "Cost", ""].map(
                (h, i) => (
                  <TH key={i}>{h}</TH>
                )
              )}
            </tr>
          </THead>
          <TBody>
            {models.map((m) => {
              const u = usage[m.model_id];
              const q = quota[m.model_id];
              const priced = m.input_cost_per_mtok != null && m.output_cost_per_mtok != null;
              return (
                <TR key={m.key}>
                  <TD>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{m.name ?? m.key}</span>
                      {m.status !== "active" && <Badge dot={false}>inactive</Badge>}
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground">{m.model_id}</div>
                    {m.notes && (
                      <p className="mt-0.5 max-w-[320px] text-[11px] leading-relaxed text-muted-foreground/80">
                        {m.notes}
                      </p>
                    )}
                  </TD>
                  <TD>
                    <Select
                      value={m.tier ?? ""}
                      disabled={busy === m.key}
                      aria-label={`Tier for ${m.name ?? m.key}`}
                      onChange={(e) =>
                        send(
                          { action: "set_tier", modelKey: m.key, tier: e.target.value || null },
                          m.key,
                          e.target.value
                            ? `${m.name ?? m.key} now serves the ${e.target.value} tier`
                            : `${m.name ?? m.key} is no longer routed`
                        )
                      }
                    >
                      <option value="">— not routed —</option>
                      {TIERS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </Select>
                  </TD>
                  <TD>
                    <Input
                      defaultValue={m.fallback_order ?? ""}
                      placeholder="—"
                      disabled={busy === m.key}
                      aria-label={`Failover order for ${m.name ?? m.key}`}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== String(m.fallback_order ?? "")) {
                          send({ action: "set_order", modelKey: m.key, value: v || null }, m.key);
                        }
                      }}
                      title="Position in this tier's failover chain. Blank means never auto-selected."
                      className="w-12 text-center"
                    />
                  </TD>

                  <TD>
                    <div className="flex items-center gap-1">
                      <Input
                        defaultValue={m.quota_amount != null ? String(m.quota_amount) : ""}
                        placeholder="none"
                        disabled={busy === m.key}
                        aria-label={`Quota amount for ${m.name ?? m.key}`}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v !== (m.quota_amount != null ? String(m.quota_amount) : "")) {
                            send(
                              { action: "set_quota", modelKey: m.key, field: "quota_amount", value: v || null },
                              m.key
                            );
                          }
                        }}
                        className="w-20"
                      />
                      <Select
                        value={m.quota_unit ?? ""}
                        disabled={busy === m.key}
                        aria-label="Quota unit"
                        onChange={(e) =>
                          send(
                            { action: "set_quota", modelKey: m.key, field: "quota_unit", value: e.target.value || null },
                            m.key
                          )
                        }
                        className="h-8 px-1 text-[11px]"
                      >
                        <option value="">unit</option>
                        <option value="tokens">tokens</option>
                        <option value="requests">requests</option>
                        <option value="usd">$</option>
                      </Select>
                    </div>
                    <Select
                      value={m.quota_window ?? ""}
                      disabled={busy === m.key}
                      aria-label="Quota refill window"
                      onChange={(e) =>
                        send(
                          { action: "set_quota", modelKey: m.key, field: "quota_window", value: e.target.value || null },
                          m.key
                        )
                      }
                      className="mt-1 h-8 w-full text-[11px]"
                    >
                      <option value="">refills…</option>
                      <option value="rolling_4h">every 4 hours</option>
                      <option value="rolling_24h">every 24 hours</option>
                      <option value="daily">daily (SGT)</option>
                      <option value="monthly">monthly (SGT)</option>
                      <option value="none">never (prepaid)</option>
                    </Select>
                  </TD>

                  <TD>
                    {q ? (
                      <>
                        {/* A BAR AS WELL AS A NUMBER. Consumption was a
                            percentage in one of three colours, which says
                            nothing to anyone who cannot separate them and
                            nothing at all in a screenshot. The bar encodes the
                            same value by length. */}
                        <div className="text-xs font-medium tabular">{q.pct.toFixed(0)}%</div>
                        <div className="mt-1 h-1 w-16 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              q.pct >= 90 ? "bg-danger" : q.pct >= 70 ? "bg-warning" : "bg-success"
                            )}
                            style={{ width: `${Math.min(100, q.pct)}%` }}
                          />
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {q.unit === "usd" ? `$${q.used.toFixed(2)}` : q.used.toLocaleString()} used
                        </div>
                        {q.pct >= 90 && (
                          <div className="text-[10px] font-medium text-danger">failing over</div>
                        )}
                      </>
                    ) : (
                      <span className="text-[11px] text-muted-foreground/70">unmetered</span>
                    )}
                  </TD>

                  {(["input_cost_per_mtok", "output_cost_per_mtok"] as const).map((f) => (
                    <TD key={f}>
                      <Input
                        defaultValue={m[f] != null ? String(m[f]) : ""}
                        placeholder="—"
                        disabled={busy === m.key}
                        aria-label={`${f === "input_cost_per_mtok" ? "Input" : "Output"} price per Mtok for ${m.name ?? m.key}`}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          const current = m[f] != null ? String(m[f]) : "";
                          if (v !== current)
                            send(
                              { action: "set_price", modelKey: m.key, field: f, value: v || null },
                              m.key,
                              v
                                ? `${m.name ?? m.key} price set to ${v}/Mtok`
                                : `${m.name ?? m.key} price cleared`
                            );
                        }}
                        className="w-20"
                      />
                    </TD>
                  ))}
                  <TD className="text-muted-foreground">
                    {u ? (
                      <>
                        <span className="tabular">{u.calls}</span>
                        <div className="text-[11px] text-muted-foreground/70">
                          {(u.inTok / 1000).toFixed(0)}k in · {(u.outTok / 1000).toFixed(0)}k out
                        </div>
                      </>
                    ) : (
                      <span className="text-muted-foreground/60">never</span>
                    )}
                  </TD>
                  <TD className={priced ? "tabular" : "text-warning-foreground"}>
                    {u ? (priced ? money(u.cost) : "unpriced") : "—"}
                  </TD>
                  <TD>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === m.key}
                      onClick={() =>
                        send(
                          { action: "toggle_model", modelKey: m.key },
                          m.key,
                          `${m.name ?? m.key} ${m.status === "active" ? "disabled" : "enabled"}`
                        )
                      }
                    >
                      {busy === m.key ? "…" : m.status === "active" ? "Disable" : "Enable"}
                    </Button>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </TableWrap>

      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send({ action: "add_model", ...draft }, "add");
            setDraft({ providerKey: providers[0]?.key ?? "", modelId: "", name: "", inCost: "", outCost: "" });
            setAdding(false);
          }}
          className="mt-3 flex flex-wrap items-center gap-2"
        >
          <Select
            value={draft.providerKey}
            onChange={(e) => setDraft({ ...draft, providerKey: e.target.value })}
            aria-label="Provider"
          >
            {providers.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </Select>
          <Input
            required
            value={draft.modelId}
            onChange={(e) => setDraft({ ...draft, modelId: e.target.value })}
            placeholder="model id, e.g. claude-sonnet-5"
            aria-label="Model id"
            className="w-56"
          />
          <Input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="display name"
            aria-label="Display name"
            className="w-36"
          />
          <Input
            value={draft.inCost}
            onChange={(e) => setDraft({ ...draft, inCost: e.target.value })}
            placeholder="$/Mtok in"
            aria-label="Input price per Mtok"
            className="w-24"
          />
          <Input
            value={draft.outCost}
            onChange={(e) => setDraft({ ...draft, outCost: e.target.value })}
            placeholder="$/Mtok out"
            aria-label="Output price per Mtok"
            className="w-24"
          />
          <Button size="sm" type="submit" disabled={busy === "add"}>
            Add
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <Button variant="outline" size="sm" className="mt-3" onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Register a model
        </Button>
      )}
      <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
        Registering a model does not route traffic to it — leave the tier as <em>not routed</em> to
        benchmark it first. That is what the tier column is for.
      </p>

      {/* ---- Limits ---- */}
      <SectionHeader
        title="Limits"
        description={
          <>
            Two different controls. The <strong className="text-foreground">rate limit</strong> is a
            runaway-loop detector: nobody types sixty questions an hour, so tripping it means
            something is retrying, and it refuses. The{" "}
            <strong className="text-foreground">spend cap</strong> is a business decision — whether to
            refuse everyone, or say something and carry on, depends on whether you would rather
            over-spend or under-serve. It defaults to <em>alert</em> for that reason: a cap that
            silently switches MIRA off mid-morning, with nobody having agreed to it, is worse than a
            bill.
          </>
        }
      />
      <TableWrap className="max-w-4xl">
        <Table>
          <THead>
            <tr>
              {["Assistant", "Questions/hour", "Daily cap", "At the cap", ""].map((h, i) => (
                <TH key={i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {assistants.map((a) => (
              <TR key={a.key}>
                <TD className="font-medium">{a.name}</TD>
                <TD>
                  <Input
                    defaultValue={a.rate_limit_per_hour ?? 60}
                    disabled={busy === a.key}
                    aria-label={`Questions per hour for ${a.name}`}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== String(a.rate_limit_per_hour ?? 60)) {
                        send(
                          { action: "set_limit", assistantKey: a.key, field: "rate_limit_per_hour", value: v },
                          a.key
                        );
                      }
                    }}
                    className="w-20"
                  />
                </TD>
                <TD>
                  <Input
                    defaultValue={a.spend_cap_usd != null ? String(a.spend_cap_usd) : ""}
                    placeholder="no cap"
                    disabled={busy === a.key}
                    aria-label={`Daily spend cap for ${a.name}`}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      const cur = a.spend_cap_usd != null ? String(a.spend_cap_usd) : "";
                      if (v !== cur) {
                        send(
                          { action: "set_limit", assistantKey: a.key, field: "spend_cap_usd", value: v || null },
                          a.key
                        );
                      }
                    }}
                    className="w-24"
                  />
                </TD>
                <TD>
                  <Select
                    value={a.spend_cap_action ?? "alert"}
                    disabled={busy === a.key}
                    aria-label={`What happens at the cap for ${a.name}`}
                    onChange={(e) =>
                      send(
                        { action: "set_limit", assistantKey: a.key, field: "spend_cap_action", value: e.target.value },
                        a.key
                      )
                    }
                  >
                    <option value="alert">log it, keep answering</option>
                    <option value="refuse">stop answering</option>
                  </Select>
                </TD>
                <TD className="text-[11px] text-muted-foreground">
                  {a.spend_cap_usd == null
                    ? "no cap set — the rate limit still applies"
                    : a.spend_cap_action === "refuse"
                      ? "MIRA stops until midnight (Singapore)"
                      : "answers anyway, logged loudly"}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>
      <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Super admins and machine callers are exempt from the rate limit — locking out the
        administrator is the one failure an access system must not have, and the eval suite fires
        twenty-five questions in a few minutes. Machine callers are <em>not</em> exempt from the
        spend cap: a service in a loop is exactly the runaway it exists for.
      </p>
    </>
  );
}
