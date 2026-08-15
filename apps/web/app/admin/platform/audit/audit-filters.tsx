"use client";

import { useRouter, useSearchParams } from "next/navigation";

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
  current: { table?: string; actor?: string; action?: string };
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

  const select: React.CSSProperties = { fontSize: 13, padding: "6px", border: "1px solid #ddd", borderRadius: 4 };
  const active = current.table || current.actor || current.action;

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 20, flexWrap: "wrap" }}>
      <select value={current.table ?? ""} onChange={(e) => setParam("table", e.target.value)} style={select}>
        <option value="">All tables</option>
        {tables.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>

      <select value={current.actor ?? ""} onChange={(e) => setParam("actor", e.target.value)} style={select}>
        <option value="">Anyone</option>
        {actors.map((a) => (
          <option key={a} value={a}>
            {nameById[a] ?? a}
          </option>
        ))}
      </select>

      <select value={current.action ?? ""} onChange={(e) => setParam("action", e.target.value)} style={select}>
        <option value="">Any action</option>
        {["create", "update", "delete"].map((a) => (
          <option key={a} value={a}>
            {a}
          </option>
        ))}
      </select>

      {active && (
        <button
          onClick={() => router.push("/admin/platform/audit")}
          style={{ border: "none", background: "none", color: "#06c", cursor: "pointer", fontSize: 12 }}
        >
          clear
        </button>
      )}
    </div>
  );
}
