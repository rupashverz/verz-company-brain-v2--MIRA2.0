"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";

export interface Candidate {
  website_id: string;
  domain: string;
  client_name: string | null;
  service_lines: number;
  next_expiry: string | null;
  contract_value: number | null;
  down_alerts: number;
  down_alerts_90d: number;
  last_down_at: string | null;
  rank_reason: "failed_recently" | "failed_before" | "contract_value" | "has_live_services";
  rank_tier: number;
}

/**
 * WHY EACH ROW SAYS WHY IT IS HERE. A ranked list whose ordering is invisible
 * is one nobody trusts: the second time a reader disagrees with the order they
 * stop reading it. The reason is the column, not a tooltip.
 */
const REASON: Record<Candidate["rank_reason"], { label: string; tone: "danger" | "warning" | "neutral" }> = {
  failed_recently: { label: "went down recently", tone: "danger" },
  failed_before: { label: "has failed before", tone: "warning" },
  contract_value: { label: "high contract value", tone: "neutral" },
  has_live_services: { label: "live services", tone: "neutral" },
};

export function Suggested({ candidates, totalCandidates }: { candidates: Candidate[]; totalCandidates: number }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [added, setAdded] = React.useState<Set<string>>(new Set());

  if (!candidates.length) return null;

  async function add(c: Candidate) {
    setBusy(c.domain);
    try {
      const res = await fetch("/api/admin/site-watchlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "add",
          domain: c.domain,
          label: c.client_name ?? null,
          note: `Suggested: ${REASON[c.rank_reason].label}${
            c.down_alerts_90d ? ` (${c.down_alerts_90d} down-alerts in 90 days)` : ""
          }`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Could not add it");
      // Removed from the suggestions optimistically, then refreshed — the view
      // excludes watched domains, so a refresh drops it anyway. This just stops
      // the row sitting there looking un-clicked.
      setAdded((s) => new Set(s).add(c.domain));
      toast.success(`${c.domain} added to the watchlist`);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add it");
    } finally {
      setBusy(null);
    }
  }

  const shown = candidates.filter((c) => !added.has(c.domain));

  return (
    <Panel
      className="mt-4"
      title="Worth watching"
      description="Sites with live services that are not on the watchlist yet, ranked by how much reason there is to watch them. Nothing here is being checked — adding is one click, and it is always your call."
    >
      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>Site</TH>
              <TH>Client</TH>
              <TH>Why</TH>
              <TH className="text-right">Down (90d)</TH>
              <TH className="text-right">Next expiry</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {shown.map((c) => (
              <TR key={c.website_id}>
                <TD className="font-medium">{c.domain}</TD>
                <TD className="text-muted-foreground">{c.client_name ?? "—"}</TD>
                <TD>
                  <Badge tone={REASON[c.rank_reason].tone}>{REASON[c.rank_reason].label}</Badge>
                </TD>
                <TD className="text-right tabular-nums">
                  {c.down_alerts_90d > 0 ? c.down_alerts_90d : <span className="text-muted-foreground">—</span>}
                </TD>
                <TD className="text-right tabular-nums text-muted-foreground">
                  {c.next_expiry ? c.next_expiry.slice(0, 10) : "—"}
                </TD>
                <TD className="text-right">
                  <Button size="sm" variant="secondary" disabled={busy === c.domain} onClick={() => add(c)}>
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    {busy === c.domain ? "Adding…" : "Watch"}
                  </Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>

      {/*
        NO "ADD ALL" BUTTON, DELIBERATELY.

        The version of this item before 2026-08-21 proposed deriving a watchlist
        of ~2,900 domains automatically. That reversed a decision Rupash had
        already made on 2026-08-18 — check the sites he names, deeply, rather
        than every site shallowly — taken because the broad sweep produced 520
        findings nobody worked through, 376 of them the same kind.

        A bulk-add button is that same mistake behind one click. The list
        suggests; a person decides, one site at a time.
      */}
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Showing the {shown.length} strongest of <strong className="text-foreground">{totalCandidates}</strong> sites
        with live services. There is deliberately no “add all”: the nightly check is deep rather than broad —
        nameservers, A record, mail, certificate and forms — and it is worth that on sites somebody chose, not on
        everything we host.
      </p>
    </Panel>
  );
}
