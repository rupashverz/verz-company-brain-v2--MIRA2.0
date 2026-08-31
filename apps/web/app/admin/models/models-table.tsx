"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { AlertTriangle, Plus } from "lucide-react";
import { cn } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { TableWrap, Table, THead, TBody, TR, TH, TD, Input, Select } from "@/components/ui/table";

interface Provider {
  key: string;
  name: string;
  base_url: string | null;
  api_key_env: string | null;
  status: string;
  notes: string | null;
  /** 16.F.44, migration 0185. Failover order; 1 is tried first. */
  priority: number | null;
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
  supports_tools: boolean;
  min_completion_tokens: number | null;
}

type Usage = Record<string, { calls: number; cost: number; unpriced: number; inTok: number; outTok: number }>;

const TIERS = ["cheap", "medium", "strong"] as const;

/**
 * 16.F.44. What a tier is CALLED on screen.
 *
 * The stored values stay cheap/medium/strong — they are what the router, the
 * classifier and every eval already speak, and renaming a column to improve a
 * label is how two vocabularies start disagreeing. What changes is only what
 * an administrator reads, because Rupash asked for a page "suitable for
 * non-technical administrators" and a tier named `cheap` describes the PRICE
 * while the thing being chosen is the DIFFICULTY of the question.
 */
const TIER_LABEL: Record<string, string> = {
  cheap: "Simple",
  medium: "Medium",
  strong: "Complex",
};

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

  // ── 16.F.38 — WHICH ONE IS THE DEFAULT, DERIVED THE WAY THE ROUTER
  //    DERIVES IT ───────────────────────────────────────────────────────────
  //
  // `loadChains()` orders a tier by `fallback_order` and skips any model whose
  // PROVIDER is inactive, so the model that actually answers is the first one
  // left after both filters. Computed here the same way rather than stored,
  // because a stored `is_default` would be a second answer to a question the
  // chain already answers — and this repo's most expensive recurring lesson is
  // two implementations of one decision drifting apart.
  //
  // A model with NO order is deliberately never the default: the table's own
  // description says an unordered model "is never auto-selected", which is
  // what registering one to benchmark should look like.
  const providerActive = new Set(providers.filter((p) => p.status === "active").map((p) => p.key));

  // ── 16.F.44 — SORTED THE WAY THE ROUTER SORTS, WHICH CHANGED UNDER IT ────
  //
  // This block used to order a tier by `fallback_order` ALONE. That was right
  // while position was unique across the whole tier; 0185 made it unique per
  // (provider, tier) so that a provider could be exhausted before the next one
  // is tried — and the moment it did, ordering by position alone started
  // naming the wrong default. Two providers both hold position 1 now.
  //
  // So it mirrors `loadChains()` exactly: **provider priority first, position
  // second.** Two implementations of "which model answers" is the drift this
  // repo pays for most often, and here they would disagree on the one fact
  // the screen exists to state.
  const providerRank = new Map(providers.map((p) => [p.key, p.priority ?? 99]));
  const chainFor = (t: string) =>
    models
      .filter(
        (m) =>
          m.tier === t &&
          m.status === "active" &&
          providerActive.has(m.provider_key) &&
          m.fallback_order != null
      )
      .sort(
        (a, b) =>
          (providerRank.get(a.provider_key) ?? 99) - (providerRank.get(b.provider_key) ?? 99) ||
          (a.fallback_order ?? 0) - (b.fallback_order ?? 0)
      );

  const defaultByTier = new Map<string, string>();
  for (const t of TIERS) {
    const first = chainFor(t)[0];
    if (first) defaultByTier.set(t, first.key);
  }

  // ── THE DEFAULT PROVIDER, AND WHY IT IS NOT STORED ──────────────────────
  //
  // Rupash: *"if that default provider is disabled (manually) then system
  // should say which is the default provider and model now."* It does, with no
  // second edit anywhere, precisely BECAUSE nothing stores it: the default is
  // the highest-priority ACTIVE provider, so disabling one re-elects the next
  // on the very next render. A stored `is_default` would need updating in
  // lockstep and would be free to disagree.
  const activeByPriority = providers
    .filter((p) => p.status === "active")
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const defaultProvider = activeByPriority[0] ?? null;

  /** DEFAULT, FALLBACK #n, or DISABLED — the role a provider plays right now. */
  const roleOf = (p: Provider) => {
    if (p.status !== "active") return { label: "disabled", tone: "neutral" as const };
    const idx = activeByPriority.findIndex((a) => a.key === p.key);
    return idx === 0
      ? { label: "default", tone: "brand" as const }
      : { label: `fallback #${idx}`, tone: "neutral" as const };
  };

  // 16.F.44. Provider priority, then tier, then position inside the provider —
  // the same three keys the router sorts by, so the table reads as the chain.
  const TIER_RANK: Record<string, number> = { cheap: 0, medium: 1, strong: 2 };
  const groupedModels = [...models].sort(
    (a, b) =>
      (providerRank.get(a.provider_key) ?? 99) - (providerRank.get(b.provider_key) ?? 99) ||
      (TIER_RANK[a.tier ?? ""] ?? 9) - (TIER_RANK[b.tier ?? ""] ?? 9) ||
      (a.fallback_order ?? 99) - (b.fallback_order ?? 99)
  );

  /** Which tiers this provider currently leads, via the model it owns. */
  const leadsTiers = (providerKey: string) =>
    [...defaultByTier.entries()]
      .filter(([, modelKey]) => models.find((m) => m.key === modelKey)?.provider_key === providerKey)
      .map(([tier]) => tier);
  const [adding, setAdding] = useState(false);
  // `tier` and `order` default to blank, which is 0154's "registered but not
  // routed" — unchanged behaviour for anyone who ignores the two new fields.
  // They exist so a CHAIN can be built here (16.F.51): a model that already
  // serves one complexity can now be added as a fallback for another, which
  // the key derivation used to refuse as a duplicate.
  const EMPTY_DRAFT = {
    providerKey: providers[0]?.key ?? "",
    modelId: "",
    name: "",
    inCost: "",
    outCost: "",
    tier: "",
    order: "",
  };
  const [draft, setDraft] = useState(EMPTY_DRAFT);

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

      {/*
      {/*
        ── 16.F.50 — THE FAILOVER MATRIX, AS A MATRIX ────────────────────────

        Rupash: *"what is the setting if the simple model fails and then what
        next model it will pickup etc etc.. I can't see that matrix in the
        backend."*

        The previous version of this panel said the same thing as a run-on
        arrow chain, and he read the page and could not find the answer —
        which settles it: a sentence you have to parse is not a matrix. One
        row per STEP, numbered, so "if Simple fails, what is next" is read off
        rather than worked out.

        Derived from the same two columns the router sorts by, so it cannot
        describe an order the next question will not follow.
      */}
      <Panel
        className="mt-4"
        title="Failover matrix — what answers, and what happens when it fails"
        description="A question is classified Simple, Medium or Complex, then walks its rows in order until one model answers. Step 1 is the default. Provider priority decides which vendor is tried first; position decides the order inside a vendor. A model is only skipped if it fails, is busy, or is out of quota — the complexity never changes on the way down."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Complexity", "Step", "Provider", "Model", "Role"].map((h, i) => (
                  <TH key={i}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {TIERS.flatMap((t) => {
                const chain = chainFor(t);
                if (chain.length === 0) {
                  return [
                    <TR key={t}>
                      <TD className="font-medium">{TIER_LABEL[t]}</TD>
                      <TD colSpan={4} className="text-danger">
                        {/*
                          NOT AN EMPTY ROW. A tier with nothing reachable is
                          answered by the built-in map in the code — a blank
                          cell would read as "none configured" while a
                          compiled-in value quietly serves every question of
                          this shape.
                        */}
                        nothing reachable — answered by the built-in fallback in the code
                      </TD>
                    </TR>,
                  ];
                }
                return chain.map((m, i) => (
                  <TR key={m.key}>
                    <TD className="font-medium">{i === 0 ? TIER_LABEL[t] : ""}</TD>
                    <TD className="tabular text-muted-foreground">{i + 1}</TD>
                    <TD>{providers.find((p) => p.key === m.provider_key)?.name ?? m.provider_key}</TD>
                    <TD className="font-mono text-[11px]">{m.model_id}</TD>
                    <TD>
                      {i === 0 ? (
                        <Badge tone="brand">default</Badge>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          {chain[i - 1].provider_key === m.provider_key
                            ? "next model, same provider"
                            : "next provider"}
                        </span>
                      )}
                    </TD>
                  </TR>
                ));
              })}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- Providers ---- */}
      <Panel
        className="mt-4"
        title="Providers"
        count={providers.length}
        description="The database stores the NAME of the environment variable holding each key, never the key. This screen can tell you whether one is present; it cannot show you its value, and neither can anything that reads a database backup."
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["Priority", "Provider", "Endpoint", "Key", "Status", ""].map((h, i) => (
                <TH key={i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {providers.map((p) => (
              <TR key={p.key}>
                {/*
                  16.F.44. The one number that decides everything else on this
                  screen. Editing it RESEQUENCES the others — 0185 makes
                  priority unique, so "move this to #1" necessarily displaces
                  whoever held it, and making somebody clear the slot first
                  would be a puzzle rather than a control.
                */}
                <TD>
                  <Input
                    className="w-14"
                    defaultValue={p.priority ?? ""}
                    disabled={busy === p.key}
                    aria-label={`Failover priority for ${p.name}`}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== String(p.priority ?? "") && v !== "") {
                        send(
                          { action: "set_provider_priority", providerKey: p.key, value: v },
                          p.key,
                          `${p.name} moved to priority #${v}`
                        );
                      }
                    }}
                  />
                </TD>
                <TD>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{p.name}</span>
                    {/*
                      DEFAULT / FALLBACK #n / DISABLED — the role this provider
                      plays RIGHT NOW, derived from priority and status rather
                      than stored, so disabling the default re-elects the next
                      one with no second edit anywhere.
                    */}
                    <Badge tone={roleOf(p).tone}>{roleOf(p).label}</Badge>
                    {/*
                      16.F.38. A provider is "the default" for a TIER, never in
                      general — the whole point of the chain is that cheap and
                      strong can sit with different vendors. So the badge names
                      the tiers it currently leads, and says nothing when it
                      leads none.
                    */}
                    {leadsTiers(p.key).length > 0 && (
                      <Badge>default for {leadsTiers(p.key).join(", ")}</Badge>
                    )}
                  </div>
                  {p.notes && (
                    <p
                      title={p.notes}
                      className="mt-0.5 line-clamp-2 max-w-[340px] text-[11px] leading-relaxed text-muted-foreground"
                    >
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
                  {/*
                    16.F.49. DELETING A PROVIDER TAKES ITS MODELS WITH IT —
                    models.provider_key cascades (0038). That is correct, since
                    a model naming a provider that no longer exists could never
                    be served, but it is emphatically not obvious from a button
                    labelled "Delete". So the count is named in the prompt
                    BEFORE it happens rather than discovered in an audit log
                    afterwards.
                  */}
                  <Button
                    size="sm"
                    variant="outline"
                    className="ml-1.5 text-danger"
                    disabled={busy === p.key}
                    onClick={() => {
                      const mine = models.filter((m) => m.provider_key === p.key).length;
                      if (
                        !window.confirm(
                          `Delete ${p.name}? This also deletes its ${mine} model${mine === 1 ? "" : "s"}, ` +
                            `and cannot be undone. Disabling it instead keeps everything and takes it out of rotation.`
                        )
                      )
                        return;
                      send({ action: "delete_provider", providerKey: p.key }, p.key, `${p.name} deleted`);
                    }}
                  >
                    Delete
                  </Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      {/* ---- Models ---- */}
      <Panel
        className="mt-4"
        title="Models"
        count={models.length}
        description="A tier is how work is routed: cheap for classification, medium for the question loop, strong for multi-step investigation. A tier holds an ORDERED CHAIN, not one model: order 1 answers, and the rest are what failover reaches for. What the database enforces is that no two active models share a tier AND a position, because that would make which one answers depend on row order. A model with no order is never auto-selected, which is what registering one to benchmark should look like."
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["Model", "Tier", "Order", "Tools", "Min out", "Quota", "Used", "$/Mtok in", "$/Mtok out", "Calls", "Cost", ""].map(
                (h, i) => (
                  <TH key={i}>{h}</TH>
                )
              )}
            </tr>
          </THead>
          <TBody>
            {/*
              ── 16.F.44 — PARENT AND CHILD, NOT A FLAT LIST ──────────────────

              Rupash: *"Every model must belong to a provider. The UI should
              clearly show this relationship. Do not display all models as one
              unrelated flat list."*

              Sorted the way the router walks them — provider priority, then
              tier, then position inside the provider — and a header row is
              emitted whenever the provider changes. So reading down the table
              IS reading the failover order, rather than a list whose sequence
              means nothing.
            */}
            {groupedModels.map((m, idx) => {
              const u = usage[m.model_id];
              const q = quota[m.model_id];
              const priced = m.input_cost_per_mtok != null && m.output_cost_per_mtok != null;
              const reachable = m.status === "active" && providerActive.has(m.provider_key);
              const isDefault = m.tier ? defaultByTier.get(m.tier) === m.key : false;
              const prev = groupedModels[idx - 1];
              const startsProvider = !prev || prev.provider_key !== m.provider_key;
              const owner = providers.find((p) => p.key === m.provider_key);
              return (
                <Fragment key={m.key}>
                {startsProvider && owner && (
                  <tr className="border-t border-border bg-muted/40">
                    <TD colSpan={12}>
                      <div className="flex flex-wrap items-center gap-2 py-0.5">
                        <span className="font-medium">{owner.name}</span>
                        <Badge tone={roleOf(owner).tone}>{roleOf(owner).label}</Badge>
                        <span className="text-[11px] text-muted-foreground">
                          priority #{owner.priority ?? "—"}
                        </span>
                        {!keyPresent[owner.key] && <Badge tone="danger">key missing</Badge>}
                      </div>
                    </TD>
                  </tr>
                )}
                <TR>
                  <TD>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{m.name ?? m.key}</span>
                      {/*
                        16.F.38. Rupash: *"I don't see DEFAULT TAG of the
                        Provider and MODEL in the backend so don't know which
                        is default."* There is no `is_default` column and there
                        should not be — the default is DERIVED (lowest order
                        among reachable models in the tier), so a stored flag
                        would be a second answer to a question the chain
                        already answers, free to disagree with it. Shown, not
                        stored.
                      */}
                      {isDefault && <Badge>default for {m.tier}</Badge>}
                      {m.status !== "active" && <Badge dot={false}>inactive</Badge>}
                      {/*
                        A model can be switched ON and still answer nothing,
                        because `loadChains()` skips any model whose PROVIDER
                        is inactive. That is real routing behaviour, not a
                        display detail — and showing "active" beside a model
                        the router will never call is the same lie the key
                        badge told before 16.F.35.
                      */}
                      {m.status === "active" && !providerActive.has(m.provider_key) && (
                        <Badge dot={false} tone="warning">
                          provider off — not reachable
                        </Badge>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground">{m.model_id}</div>
                    {m.notes && (
                      /*
                        16.F.50. CLAMPED, and the notes were also shortened at
                        the source in 0188. Rupash: *"shorten comments from the
                        Model Page as it increase the height of the row."* Both,
                        because trimming the data fixes today and the clamp
                        stops the next long note undoing it — the full text is
                        still there on hover for anyone who wants it.
                      */
                      <p
                        title={m.notes}
                        className="mt-0.5 line-clamp-2 max-w-[320px] text-[11px] leading-relaxed text-muted-foreground/80"
                      >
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
                          {TIER_LABEL[t]}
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
                    <Select
                      value={m.supports_tools ? "yes" : "no"}
                      disabled={busy === m.key}
                      aria-label={`Tool support for ${m.name ?? m.key}`}
                      title="Can this model be given tool definitions? A model that cannot is never offered for a request carrying them - which is every real question. It can still serve the complexity classifier, which sends none."
                      onChange={(e) =>
                        send(
                          { action: "set_capability", modelKey: m.key, field: "supports_tools", value: e.target.value === "yes" },
                          m.key,
                          e.target.value === "yes"
                            ? `${m.name ?? m.key} may now be given tools`
                            : `${m.name ?? m.key} will no longer answer questions`
                        )
                      }
                      className="w-16"
                    >
                      <option value="yes">yes</option>
                      <option value="no">no</option>
                    </Select>
                  </TD>

                  <TD>
                    <Input
                      defaultValue={m.min_completion_tokens ?? ""}
                      placeholder="—"
                      disabled={busy === m.key}
                      aria-label={`Minimum completion tokens for ${m.name ?? m.key}`}
                      title="Smallest completion budget at which this model answers at all. A reasoning model spends its first output tokens thinking, so a tighter cap returns EMPTY content - the classifier at 8 and at 64 did exactly that, silently, on every call. Any caller's cap is raised to this floor. Blank means unknown."
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== String(m.min_completion_tokens ?? "")) {
                          send(
                            { action: "set_capability", modelKey: m.key, field: "min_completion_tokens", value: v || "" },
                            m.key
                          );
                        }
                      }}
                      className="w-16 text-center"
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
                    {/*
                      16.F.49. Rupash: *"models & provider can't be deleted
                      from backend and we need function to delete."*

                      CONFIRMED IN THE BROWSER, because this is the one action
                      a toggle cannot undo. The route refuses a delete that
                      would leave a tier with no reachable model, so the
                      dangerous case is already closed server-side — this
                      prompt is about the ordinary case of clicking the wrong
                      row.
                    */}
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-1.5 text-danger"
                      disabled={busy === m.key}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Delete ${m.name ?? m.key} (${m.model_id})? This cannot be undone — ` +
                              `disabling it instead keeps the row and takes it out of rotation.`
                          )
                        )
                          return;
                        send({ action: "delete_model", modelKey: m.key }, m.key, `${m.name ?? m.key} deleted`);
                      }}
                    >
                      Delete
                    </Button>
                  </TD>
                </TR>
                </Fragment>
              );
            })}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send({ action: "add_model", ...draft }, "add");
            setDraft(EMPTY_DRAFT);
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
          <Select
            value={draft.tier}
            onChange={(e) =>
              // Clearing the complexity clears the position with it. A
              // position with nothing to be a position within is refused by
              // both the route and the function, so letting the form hold
              // that state only produces an error the user did not choose.
              setDraft({ ...draft, tier: e.target.value, order: e.target.value ? draft.order : "" })
            }
            aria-label="Complexity"
          >
            <option value="">not routed</option>
            <option value="cheap">{TIER_LABEL.cheap}</option>
            <option value="medium">{TIER_LABEL.medium}</option>
            <option value="strong">{TIER_LABEL.strong}</option>
          </Select>
          <Select
            value={draft.order}
            onChange={(e) => setDraft({ ...draft, order: e.target.value })}
            aria-label="Position in the chain"
            disabled={!draft.tier}
          >
            <option value="">position…</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "1 — tried first" : `${n}`}
              </option>
            ))}
          </Select>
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
        Leave the complexity as <em>not routed</em> to register a model without sending it any
        traffic, so it can be benchmarked first. Setting a complexity and a position adds it to that
        chain: position 1 is tried first, and the rest are the order it falls back through. One model
        may sit in several chains — the same model can lead one complexity and back up another.
      </p>

      {/* ---- Limits ---- */}
      <Panel
        className="mt-4"
        title="Limits"
        count={assistants.length}
        description="The rate limit is a runaway-loop detector: nobody types sixty questions an hour, so tripping it means something is retrying. The spend cap is a business decision, and it defaults to alert because a cap that silently switches MIRA off mid-morning is worse than a bill."
      >
        <TableWrap flush>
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
      </Panel>
      <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Super admins and machine callers are exempt from the rate limit — locking out the
        administrator is the one failure an access system must not have, and the eval suite fires
        twenty-five questions in a few minutes. Machine callers are <em>not</em> exempt from the
        spend cap: a service in a loop is exactly the runaway it exists for.
      </p>
    </>
  );
}
