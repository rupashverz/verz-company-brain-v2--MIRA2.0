"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { when, whenDate } from "@/lib/ui";
import { Acknowledge } from "./acknowledge";

export const LABELS: Record<string, { text: string; tone: "danger" | "warning" }> = {
  no_dns_but_active: { text: "domain does not resolve", tone: "danger" },
  down_but_active: { text: "no response (may be blocking us)", tone: "warning" },
  cert_expired: { text: "certificate expired", tone: "danger" },
  live_but_expired: { text: "live, recorded expired", tone: "warning" },
};

export interface Finding {
  domain: string;
  finding: string;
  reachable: boolean | null;
  http_status: number | null;
  cert_valid_to: string | null;
  cert_days_remaining: number | null;
  recorded_status: string | null;
  recorded_expiry: string | null;
  first_seen_down: string | null;
}

/**
 * The findings list, with a way to accept several at once.
 *
 * WHY THIS OVERRIDES A DECISION ALREADY WRITTEN DOWN. The site-checks route
 * used to say, in its own header, that there would be no bulk button: a
 * blanket acknowledge "would turn 517 individual judgements into one click
 * nobody could later account for". Right about the risk, wrong about the
 * remedy, and the data settled it — **520 findings are outstanding, 376 of
 * them the same kind**. Acknowledging those one at a time is not a safeguard;
 * it is why the list stops being read, which is the exact failure
 * acknowledging was built to end.
 *
 * What made the old design safe was the AUDIT ROW, not the request count, and
 * that is preserved exactly: the endpoint writes one row per domain, each
 * naming its own finding, plus the batch size so a sweep does not read a year
 * later like a considered decision about one site.
 *
 * THE SELECTION IS ALWAYS EXPLICIT. There is no "acknowledge all" — "select
 * every row on this page" is as far as it goes, and the count is on the button
 * so what is about to happen is visible before it does. Above ten, the dialog
 * requires a reason, because one click over ten domains is where the "why"
 * gets lost.
 */
export function FindingsTable({ findings }: { findings: Finding[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);

  const allSelected = findings.length > 0 && selected.size === findings.length;

  function toggle(domain: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) next.delete(domain);
      else next.add(domain);
      return next;
    });
  }

  async function acknowledgeSelected() {
    const domains = [...selected];
    if (!domains.length) return;

    const needsNote = domains.length > 10;
    const result = await confirmAction({
      title: `Acknowledge ${domains.length} finding${domains.length === 1 ? "" : "s"}?`,
      body: "Acknowledging is not fixing. It records that somebody has looked and decided these need nothing — the nightly sweep keeps checking them.",
      confirmLabel: `Acknowledge ${domains.length}`,
      consequences: [
        "Each domain gets its own audit entry naming its own finding, so this stays accountable per site.",
        "They drop off this list until the next sweep finds something new.",
        "Any one of them can be put back individually afterwards.",
      ],
      prompt: needsNote
        ? {
            label: "Why are these being accepted?",
            placeholder: "hosting blocks our probes · client moved away · renewal already processed",
            required: true,
          }
        : { label: "Reason (optional)", placeholder: "hosting blocks our probes" },
    });
    if (!result) return;

    setBusy(true);
    try {
      const res = await fetch("/api/admin/site-checks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domains, acknowledge: true, note: result.value }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);

      setSelected(new Set());
      router.refresh();

      // The endpoint reports what it could not find and how many audit rows it
      // wrote. Reporting only the happy number is how "12 of 14" becomes "12"
      // and nobody ever learns about the other two.
      const missing: string[] = json.missing ?? [];
      if (missing.length) {
        toast.error(
          `${json.updated} acknowledged. Not on record, so untouched: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}.`
        );
      } else if (json.recorded < json.updated) {
        toast.error(
          `${json.updated} acknowledged, but only ${json.recorded} audit entries were written. The change happened; the record is incomplete.`
        );
      } else {
        toast.success(`${json.updated} acknowledged, each with its own audit entry.`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-brand-muted/40 px-3 py-2 text-[13px]">
          <strong className="tabular">{selected.size}</strong>
          <span>selected</span>
          <Button size="sm" disabled={busy} onClick={acknowledgeSelected}>
            <Check className="size-3.5" />
            {busy ? "Working…" : `Acknowledge ${selected.size}`}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            Each gets its own audit entry
          </span>
        </div>
      )}

      <TableWrap flush>
        <Table>
          <THead>
            <tr>
              <TH className="w-8">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() =>
                    setSelected(allSelected ? new Set() : new Set(findings.map((f) => f.domain)))
                  }
                  aria-label={allSelected ? "Clear selection" : "Select every row on this page"}
                  className="size-3.5 accent-[hsl(var(--brand))]"
                />
              </TH>
              {["Domain", "Finding", "Live", "Our record", "Since", ""].map((h, i) => (
                <TH key={h || i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {findings.map((s) => {
              const label = LABELS[s.finding] ?? { text: "certificate expiring", tone: "warning" as const };
              const isSelected = selected.has(s.domain);
              return (
                <TR key={s.domain} selected={isSelected}>
                  <TD>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggle(s.domain)}
                      aria-label={`Select ${s.domain}`}
                      className="size-3.5 accent-[hsl(var(--brand))]"
                    />
                  </TD>
                  <TD className="font-medium">{s.domain}</TD>
                  <TD className="whitespace-nowrap">
                    <Badge tone={label.tone}>{label.text}</Badge>
                  </TD>
                  <TD className="text-xs text-muted-foreground">
                    {s.reachable ? `HTTP ${s.http_status}` : "no response"}
                    {s.cert_valid_to && (
                      <div className="text-muted-foreground/70">
                        cert to {whenDate(s.cert_valid_to)}
                        {s.cert_days_remaining != null && ` (${s.cert_days_remaining}d)`}
                      </div>
                    )}
                  </TD>
                  <TD className="text-xs text-muted-foreground">
                    {s.recorded_status ?? "—"}
                    {s.recorded_expiry && (
                      <div className="text-muted-foreground/70">to {whenDate(s.recorded_expiry)}</div>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {s.first_seen_down ? when(s.first_seen_down) : "—"}
                  </TD>
                  <TD>
                    <Acknowledge domain={s.domain} finding={label.text} />
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </TableWrap>
    </>
  );
}
