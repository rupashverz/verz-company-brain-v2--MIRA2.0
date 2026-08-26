"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/table";
import { Panel } from "@/components/ui/panel";

const TIER_OPTIONS = ["", "cheap", "medium", "strong"] as const;
type TierValue = (typeof TIER_OPTIONS)[number];

/**
 * 16.F.18 — the routing settings `lib/brain/model-policy.ts` already reads
 * live (`route.ts:1132`, covered by `eval:model-policy`), given a place to
 * see and set for the first time. A separate component from `ConfigEditor`
 * on purpose: that file owns what this agent SAYS and CAN DO (prompt,
 * introduction, tools, DM policy); this owns which MODEL and REASONER
 * answer for it — a different category of setting, matching this page's own
 * existing pattern of one component per settings area (`GroupsTable` is
 * this page's other sibling, not folded into `ConfigEditor` either).
 *
 * Empty means "inherit the platform default" for all four fields — the
 * exact contract `model-policy.ts` (tiers) and migration 0110's own header
 * (`reasoner_key`) already give a NULL column. An empty `<select>` option is
 * therefore not "unset" in the sense of missing configuration; it is itself
 * a real, deliberate choice.
 */
export function AgentSettings({
  assistantKey,
  assistantName,
  departmentName,
  preferredTier,
  fallbackTier,
  taskCeilingTier,
  reasonerKey,
  reasonerOptions,
}: {
  assistantKey: string;
  assistantName: string;
  departmentName: string;
  preferredTier: string | null;
  fallbackTier: string | null;
  taskCeilingTier: string | null;
  reasonerKey: string | null;
  /** The REAL registered set (`registeredReasonerKeys()`), never hardcoded — see route.ts's own save_agent_settings for why. */
  reasonerOptions: string[];
}) {
  const [preferred, setPreferred] = useState<TierValue>((preferredTier as TierValue) ?? "");
  const [fallback, setFallback] = useState<TierValue>((fallbackTier as TierValue) ?? "");
  const [ceiling, setCeiling] = useState<TierValue>((taskCeilingTier as TierValue) ?? "");
  const [reasoner, setReasoner] = useState(reasonerKey ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty =
    preferred !== (preferredTier ?? "") ||
    fallback !== (fallbackTier ?? "") ||
    ceiling !== (taskCeilingTier ?? "") ||
    reasoner !== (reasonerKey ?? "");

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_agent_settings",
          assistantKey,
          preferredTier: preferred || null,
          fallbackTier: fallback || null,
          taskCeilingTier: ceiling || null,
          reasonerKey: reasoner || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const tierSelect = (label: string, value: TierValue, onChange: (v: TierValue) => void) => (
    <label className="text-[13px]">
      {label}
      <Select
        value={value}
        onChange={(e) => onChange(e.target.value as TierValue)}
        aria-label={label}
        className="ml-2 w-32"
      >
        <option value="">inherit default</option>
        <option value="cheap">cheap</option>
        <option value="medium">medium</option>
        <option value="strong">strong</option>
      </Select>
    </label>
  );

  return (
    <Panel
      title="Model & routing"
      description={`Which model tier and reasoner answer for ${assistantName}. Empty means it follows the platform default, the same as every one of ${departmentName}'s agents does today.`}
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-3">
        {tierSelect("Preferred tier", preferred, setPreferred)}
        {tierSelect("Fallback tier", fallback, setFallback)}
        {tierSelect("Task ceiling", ceiling, setCeiling)}

        <label className="text-[13px]">
          Reasoner
          <Select
            value={reasoner}
            onChange={(e) => setReasoner(e.target.value)}
            aria-label="Reasoner"
            className="ml-2 w-32"
          >
            <option value="">inherit default</option>
            {reasonerOptions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </label>

        <label className="text-[13px] text-muted-foreground">
          Department
          <span className="ml-2 font-mono text-xs">{departmentName}</span>
        </label>

        <Button size="sm" onClick={save} disabled={busy || !dirty}>
          {busy ? "Saving…" : "Save"}
        </Button>

        {saved && !dirty && (
          <span className="flex items-center gap-1 text-xs text-success">
            <CheckCircle2 className="size-3.5" /> saved
          </span>
        )}
        {error && (
          <span role="alert" className="flex items-center gap-1 text-xs text-danger">
            <AlertTriangle className="size-3.5" /> {error}
          </span>
        )}
      </div>
    </Panel>
  );
}
