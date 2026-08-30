"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Toolbar, Select } from "@/components/ui/table";

/**
 * Filters that live in the URL rather than in component state.
 *
 * Two reasons, and the second is the one that matters. The obvious one is that
 * filtering has to happen in Postgres — pulling every row to filter it in the
 * browser works at a few hundred and stops working exactly when the log becomes
 * worth reading.
 *
 * The other is that an audit finding is something you send to someone. "Look at
 * what happened to this person's role" should be a link, not a screenshot plus
 * instructions for reproducing the filter.
 */
export function AuditFilters({
  tables,
  actors,
  nameById,
  current,
}: {
  tables: string[];
  actors: string[];
  nameById: Record<string, string>;
  current: { table?: string; actor?: string; action?: string; from?: string; to?: string };
}) {
  const router = useRouter();
  const params = useSearchParams();

  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    // Any filter change invalidates the page number — page 4 of the old result
    // set is a different, meaningless page of the new one.
    next.delete("page");
    router.push(`/admin/platform/audit?${next.toString()}`);
  }

  const active = current.table || current.actor || current.action || current.from || current.to;

  return (
    <Toolbar>
      <Select
        value={current.table ?? ""}
        onChange={(e) => setParam("table", e.target.value)}
        aria-label="Filter by table"
      >
        <option value="">All tables</option>
        {tables.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </Select>

      <Select
        value={current.actor ?? ""}
        onChange={(e) => setParam("actor", e.target.value)}
        aria-label="Filter by who made the change"
      >
        <option value="">Anyone</option>
        {actors.map((a) => (
          <option key={a} value={a}>
            {nameById[a] ?? a}
          </option>
        ))}
      </Select>

      <Select
        value={current.action ?? ""}
        onChange={(e) => setParam("action", e.target.value)}
        aria-label="Filter by action"
      >
        <option value="">Any action</option>
        {["create", "update", "delete"].map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </Select>

      {/* 2.11.2.4 — a date range. Two native date inputs rather than a picker
          component: the browser's own is keyboard-accessible, localised and
          already understood, and "audit by date range" does not need more than
          a from and a to.

          THE DAYS ARE SINGAPORE DAYS. `page.tsx` turns these into
          `T00:00:00+08:00` and `T23:59:59.999+08:00` rather than comparing a
          bare date against a timestamptz in a UTC session — which for the eight
          hours after Singapore midnight would quietly mean yesterday. Migration
          0025 fixed exactly that for the expiry views; a filter someone types a
          date into deserves the same treatment. */}
      <input
        type="date"
        value={current.from ?? ""}
        max={current.to || undefined}
        onChange={(e) => setParam("from", e.target.value)}
        aria-label="From date"
        className="h-8 rounded-md border border-input bg-card px-2 text-[13px]"
      />
      <span className="text-xs text-muted-foreground">to</span>
      <input
        type="date"
        value={current.to ?? ""}
        min={current.from || undefined}
        onChange={(e) => setParam("to", e.target.value)}
        aria-label="To date"
        className="h-8 rounded-md border border-input bg-card px-2 text-[13px]"
      />

      {active && (
        <Button variant="link" size="sm" onClick={() => router.push("/admin/platform/audit")}>
          clear
        </Button>
      )}
    </Toolbar>
  );
}
