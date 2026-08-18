"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { AlertTriangle, ShieldAlert, RotateCcw } from "lucide-react";
import { cn, whenDate } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { Input, Select } from "@/components/ui/table";

export interface SettingRow {
  key: string;
  value: string | null;
  value_type: string;
  allowed_values: string[] | null;
  category: string;
  label: string;
  description: string | null;
  is_security: boolean;
  updated_at: string;
  updated_by_name: string | null;
  /** What the running application is using right now. */
  effective: string;
  source: "database" | "environment" | "default";
}

/**
 * Each setting saves on its own, and a security-relevant one asks first.
 *
 * NO "SAVE ALL" BUTTON. Half of these decide who can reach client data, and a
 * single form post turns "who turned the whitelist off" into a diff somebody
 * has to reconstruct. One key per request means one audit row per decision.
 *
 * THE EFFECTIVE VALUE IS SHOWN BESIDE THE FIELD, with where it comes from. A
 * settings screen that shows only what is STORED is lying whenever the stored
 * value is empty and an environment variable is doing the work, which is the
 * state every row here starts in.
 */
export function SettingsForm({ settings }: { settings: SettingRow[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>(
    Object.fromEntries(settings.map((s) => [s.key, s.value ?? ""]))
  );

  async function save(row: SettingRow, next: string) {
    // A change that alters who can reach client data is confirmed, and the
    // confirmation names the consequence rather than asking "are you sure".
    if (row.is_security) {
      const to = next.trim() === "" ? "the environment default" : `"${next.trim()}"`;
      const ok = await confirmAction({
        title: `Change ${row.label} to ${to}?`,
        body: `${row.label} decides who can reach client data.`,
        confirmLabel: "Change it",
        destructive: true,
        consequences: [
          "It takes effect within 30 seconds, on every channel.",
          "It is recorded in the audit log against your name, and that record cannot be edited or removed.",
          row.key === "BRAIN_ACCESS_MODE" && next.trim() === "allow_all"
            ? "allow_all means the staff directory stops deciding anything: anyone the channel lets through is answered."
            : "The previous value can be restored here at any time.",
        ],
      });
      if (!ok) return;
    }

    setBusy(row.key);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: row.key, value: next }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
      toast.success(
        next.trim() === ""
          ? `${row.label} handed back to the environment. In force within 30 seconds.`
          : `${row.label} set to "${next.trim()}". In force within 30 seconds.`
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  }

  const categories = [...new Set(settings.map((s) => s.category))];
  const heading = (c: string) => (c === "access" ? "Access" : c === "reasoning" ? "Reasoning" : c);

  return (
    <>
      {error && (
        <Callout tone="danger" icon={<AlertTriangle className="size-4" />} className="mb-4">
          {error}
        </Callout>
      )}

      <div className="flex flex-col gap-4">
        {categories.map((cat) => (
          <Panel
            key={cat}
            title={heading(cat)}
            description={
              cat === "access"
                ? "These decide who MIRA answers. A change takes effect within 30 seconds on every channel."
                : undefined
            }
            bodyClassName="divide-y"
          >
            {settings
              .filter((s) => s.category === cat)
              .map((row) => {
                const dirty = (draft[row.key] ?? "") !== (row.value ?? "");
                return (
                  <div key={row.key} className="flex flex-col gap-2 p-3 lg:flex-row lg:items-start">
                    <div className="min-w-0 lg:w-[42%]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium">{row.label}</span>
                        {row.is_security && (
                          <Badge tone="warning" dot={false}>
                            <ShieldAlert className="size-3" /> access
                          </Badge>
                        )}
                      </div>
                      <code className="text-[11px] text-muted-foreground">{row.key}</code>
                      {row.description && (
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                          {row.description}
                        </p>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {row.value_type === "enum" ? (
                          <Select
                            value={draft[row.key] ?? ""}
                            disabled={busy === row.key}
                            aria-label={row.label}
                            onChange={(e) => setDraft({ ...draft, [row.key]: e.target.value })}
                          >
                            <option value="">— use the environment —</option>
                            {(row.allowed_values ?? []).map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <Input
                            value={draft[row.key] ?? ""}
                            disabled={busy === row.key}
                            aria-label={row.label}
                            placeholder="— use the environment —"
                            onChange={(e) => setDraft({ ...draft, [row.key]: e.target.value })}
                            className="w-full max-w-md"
                          />
                        )}
                        <Button
                          size="sm"
                          disabled={!dirty || busy === row.key}
                          onClick={() => save(row, draft[row.key] ?? "")}
                        >
                          {busy === row.key ? "Saving…" : "Save"}
                        </Button>
                        {row.value !== null && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy === row.key}
                            title="Clear the stored value and fall back to the environment variable"
                            onClick={() => {
                              setDraft({ ...draft, [row.key]: "" });
                              save(row, "");
                            }}
                          >
                            <RotateCcw className="size-3.5" /> Reset
                          </Button>
                        )}
                      </div>

                      <div className="text-[11px] text-muted-foreground">
                        In force now:{" "}
                        <code className={cn(row.effective && "text-foreground")}>
                          {row.effective || "(empty)"}
                        </code>{" "}
                        <Badge
                          dot={false}
                          tone={row.source === "database" ? "brand" : "neutral"}
                          className="ml-1"
                        >
                          {row.source === "database"
                            ? "set here"
                            : row.source === "environment"
                              ? "from the environment"
                              : "code default"}
                        </Badge>
                        {row.updated_by_name && (
                          <span className="ml-1">
                            · last changed by {row.updated_by_name} on {whenDate(row.updated_at)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
          </Panel>
        ))}
      </div>
    </>
  );
}
