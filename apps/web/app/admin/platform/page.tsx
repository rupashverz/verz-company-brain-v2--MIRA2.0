import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { requireAdmin } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * Platform — what is genuinely shared across assistants.
 *
 * Everything here was already being WRITTEN and read by nothing. `audit_logs`
 * has 85 rows recorded by every sync, every admin action and every prompt save;
 * `lark_events` records who was refused and why; `ai_conversations` logs every
 * question with its latency and model. All three existed purely as forensic
 * material for someone willing to write SQL.
 *
 * That matters most for refusals. When access control turns someone away they
 * do not file a ticket saying "I lack the renewals capability" — they tell
 * Rupash the bot is broken. Without this screen the only way to tell a
 * permissions problem from an outage is to go and query for it.
 *
 * Read-only on purpose. The actions that belong here — trigger a backup, run a
 * sync, rotate a credential — mostly need somewhere to execute, which is the
 * droplet that does not exist yet. Showing the truth is worth having now;
 * buttons that cannot work are not.
 */
export default async function PlatformPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  // Only the questions list gets these. Connections is five rows, refusals is
  // fifteen, and the audit log already has its own filtered page — paginating
  // a five-row table is ceremony, not usability.
  const state = readListState(searchParams, { perPage: 20 });

  const [{ data: connections }, { data: conversations }, { data: refusals }, { data: audit }] =
    await Promise.all([
      supabase
        .from("connections")
        .select("key, name, kind, status, schedule, last_run_at, last_run_status, last_run_summary")
        .order("key"),
      supabase
        .from("ai_conversations")
        .select("id, channel, question, model_used, latency_ms, created_at, requested_by_employee_id, rating, cost_usd")
        .order("created_at", { ascending: false })
        .limit(1000),
      supabase
        .from("lark_events")
        .select("event_id, created_at, chat_id, sender_id, question, error")
        .eq("status", "rejected")
        .order("created_at", { ascending: false })
        .limit(15),
      supabase
        .from("audit_logs")
        .select("id, actor_type, actor_id, entity_table, action, metadata, created_at")
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

  // Down-while-recorded-active first, deliberately. A single list sorted by
  // date would bury the client outage under a dozen stale expiry records.
  const { data: siteFindings } = await supabase
    .from("site_checks")
    .select("domain, finding, reachable, http_status, cert_valid_to, cert_days_remaining, recorded_status, recorded_expiry, first_seen_down")
    .neq("finding", "ok")
    .is("acknowledged_at", null)
    .order("finding")
    .limit(25);

  const askerIds = [
    ...new Set((conversations ?? []).map((c) => c.requested_by_employee_id).filter(Boolean)),
  ];
  const { data: askers } = askerIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", askerIds)
    : { data: [] };
  const askerName = Object.fromEntries((askers ?? []).map((a) => [a.id, a.full_name]));

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 40, marginBottom: 6 };
  const sub: React.CSSProperties = {
    color: "#666",
    fontSize: 13,
    marginTop: 0,
    maxWidth: 760,
    lineHeight: 1.6,
  };
  const cell: React.CSSProperties = { padding: "8px 12px", borderTop: "1px solid #eee", fontSize: 13 };
  const th: React.CSSProperties = {
    textAlign: "left",
    padding: "6px 12px",
    fontSize: 12,
    color: "#666",
    fontWeight: 500,
  };
  const when = (s: string) => s.slice(0, 16).replace("T", " ");

  // The one list here that grows without limit — 290 rows already, and every
  // question adds one. Searched across the question text, the channel, the
  // model and the asker: "what did Poonam ask" and "which questions ran on the
  // cheap model" are both things somebody actually wants.
  const q = state.q.toLowerCase();
  const matching = (conversations ?? []).filter((c) =>
    !q ||
    [c.question, c.channel, c.model_used, askerName[c.requested_by_employee_id ?? ""]]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(q)
  );
  const pagedConversations = matching.slice((state.page - 1) * state.perPage, state.page * state.perPage);

  const statusColour = (s: string | null) =>
    s === "ok" ? "#0a7" : s === "degraded" ? "#c80" : s === "failed" ? "#b00" : "#999";

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Platform</h1>
      <p style={sub}>
        What is shared across every assistant. Anything that differs per assistant — its prompt, tools,
        groups and data sources — lives on that assistant&apos;s own page.
      </p>

      {/* ---- Connections ---- */}
      <h2 style={h2}>Connections</h2>
      <p style={sub}>
        Every source the Brain reads, and how its last run went.{" "}
        <strong>degraded</strong> means the run finished but something did not reconcile — which is a
        different problem from a failure, and worth being able to tell apart.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
        <thead>
          <tr>
            {["Source", "Schedule", "Last run", "Status", "What happened"].map((h) => (
              <th key={h} style={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(connections ?? []).map((c) => (
            <tr key={c.key}>
              <td style={{ ...cell, paddingLeft: 0, fontWeight: 500 }}>{c.name}</td>
              <td style={{ ...cell, color: "#666", fontSize: 12 }}>{c.schedule ?? "manual"}</td>
              <td style={{ ...cell, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                {c.last_run_at ? when(c.last_run_at) : "never"}
              </td>
              <td style={{ ...cell, color: statusColour(c.last_run_status) }}>
                {c.last_run_status ?? "—"}
              </td>
              <td style={{ ...cell, color: "#777", fontSize: 12, maxWidth: 380 }}>
                {c.last_run_summary ?? "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ---- Client sites ---- */}
      <h2 style={h2}>Client sites that disagree with our records</h2>
      <p style={sub}>
        From the live reconciliation sweep, and read them in this order.{" "}
        <strong>Domain does not resolve</strong> is the solid one — nothing at our end changes
        whether a domain has an A record. <strong>No response</strong> is weaker than it looks: a
        sample of these clustered heavily on one hosting block that appears nowhere among the sites
        that answered fine, which is far better explained by that host dropping our probes than by
        forty simultaneous outages. Worth looking at, not worth alarming about. The rest are records
        that drifted.
      </p>
      {siteFindings?.length ? (
        <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
          <thead>
            <tr>{["Domain", "Finding", "Live", "Our record", "Since"].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {siteFindings.map((s) => (
              <tr key={s.domain}>
                <td style={{ ...cell, paddingLeft: 0, fontWeight: 500 }}>{s.domain}</td>
                <td style={{ ...cell, color: s.finding === "no_dns_but_active" ? "#b00" : s.finding === "down_but_active" ? "#c80" : "#c80", whiteSpace: "nowrap" }}>
                  {s.finding === "no_dns_but_active"
                    ? "domain does not resolve"
                    : s.finding === "down_but_active"
                      ? "no response (may be blocking us)"
                      : s.finding === "cert_expired"
                        ? "certificate expired"
                        : s.finding === "live_but_expired"
                          ? "live, recorded expired"
                          : "certificate expiring"}
                </td>
                <td style={{ ...cell, color: "#666", fontSize: 12 }}>
                  {s.reachable ? `HTTP ${s.http_status}` : "no response"}
                  {s.cert_valid_to && (
                    <div style={{ color: "#999" }}>
                      cert to {s.cert_valid_to}
                      {s.cert_days_remaining != null && ` (${s.cert_days_remaining}d)`}
                    </div>
                  )}
                </td>
                <td style={{ ...cell, color: "#666", fontSize: 12 }}>
                  {s.recorded_status ?? "—"}
                  {s.recorded_expiry && <div style={{ color: "#999" }}>to {s.recorded_expiry}</div>}
                </td>
                <td style={{ ...cell, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                  {s.first_seen_down ? when(s.first_seen_down) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ color: "#999", fontSize: 13, marginTop: 12 }}>
          Nothing recorded yet — run <code>node scripts/check-live-vs-records.mjs</code>.
        </p>
      )}

      {/* ---- Refusals ---- */}
      <h2 style={h2}>Refused requests</h2>
      <p style={sub}>
        Somebody asked and was turned away. This is the screen that separates &quot;the bot is
        broken&quot; from &quot;the bot is working exactly as configured&quot; — the two are
        indistinguishable from the chat, and only one of them is a fault.
      </p>
      {refusals?.length ? (
        <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
          <thead>
            <tr>
              {["When", "Question", "Why it was refused"].map((h) => (
                <th key={h} style={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {refusals.map((r) => (
              <tr key={r.event_id}>
                <td style={{ ...cell, paddingLeft: 0, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                  {when(r.created_at)}
                </td>
                <td style={{ ...cell, maxWidth: 300 }}>{r.question ?? <em style={{ color: "#aaa" }}>—</em>}</td>
                <td style={{ ...cell, color: "#b00", fontSize: 12, maxWidth: 420 }}>{r.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ color: "#999", fontSize: 13, marginTop: 12 }}>Nothing has been refused.</p>
      )}

      {/* ---- Questions ---- */}
      <h2 style={h2}>Recent questions</h2>
      <p style={sub}>
        Every question, whichever channel it came in by. This is also the adoption measure — a Brain
        nobody asks questions of is a failed project however good the schema is. For whether the
        answers were any <em>good</em>, see{" "}
        <Link href="/admin/platform/quality">answer quality</Link> — ratings, the questions MIRA could
        not ground in a real client, and how each tool is behaving.
      </p>
      <ListSearch
        basePath="/admin/platform"
        state={state}
        placeholder="Search question, person, channel or model…"
        total={(conversations ?? []).length}
        shown={matching.length}
      />
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
        <thead>
          <tr>
            {["When", "Who", "Channel", "Question", "Model", "Took"].map((h) => (
              <th key={h} style={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pagedConversations.map((c) => (
            <tr key={c.id}>
              <td style={{ ...cell, paddingLeft: 0, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                {when(c.created_at)}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 12 }}>
                {askerName[c.requested_by_employee_id ?? ""] ?? (
                  <span style={{ color: "#aaa" }} title="No employee resolved — a service caller or an unmatched sender">
                    —
                  </span>
                )}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 12 }}>{c.channel}</td>
              <td style={{ ...cell, maxWidth: 300 }}>{c.question}</td>
              <td style={{ ...cell, color: "#888", fontSize: 11, fontFamily: "ui-monospace, monospace" }}>
                {c.model_used}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                {c.latency_ms != null ? `${(c.latency_ms / 1000).toFixed(1)}s` : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Pager basePath="/admin/platform" state={state} total={matching.length} />

      {/* ---- Backups, syncs and export ---- */}
      <h2 style={h2}>Backups, syncs and export</h2>
      <p style={sub}>
        The database is backed up to GitHub every night at 01:00 Singapore, onto a{" "}
        <code>backups</code> branch, and MIRA sends Rupash a message either way. Everything here can
        also be run on demand.
      </p>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12, fontSize: 13 }}>
        {[
          ["daily-backup.yml", "Back up now"],
          ["scheduled-sync.yml", "Sync Freshdesk"],
          ["sync-users.yml", "Sync the Lark directory"],
          ["live-site-checks.yml", "Check client sites"],
        ].map(([file, label]) => (
          <a
            key={file}
            href={`https://github.com/rupashverz/verz-company-brain/actions/workflows/${file}`}
            target="_blank"
            rel="noreferrer"
            style={{
              border: "1px solid #ddd",
              borderRadius: 4,
              padding: "6px 14px",
              color: "#111",
              textDecoration: "none",
              background: "#fff",
            }}
          >
            {label} ↗
          </a>
        ))}
      </div>
      <p style={{ ...sub, fontSize: 12, marginTop: 8 }}>
        These open GitHub, where the button is. Running them from inside this page needs a GitHub
        token with <code>actions:write</code> — a convenience rather than a capability, so it is not
        worth a credential until somebody actually wants it.
      </p>

      <h3 style={{ fontSize: 14, marginTop: 26, marginBottom: 4 }}>Export</h3>
      <p style={sub}>
        CSV or JSON, straight down. <strong>Every export is recorded in the audit log</strong> — this
        is the one place whose purpose is moving client data out of the system, and &ldquo;who took a
        copy of the client list, and when&rdquo; is worth being able to answer.
      </p>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 10, fontSize: 12 }}>
        {[
          "clients",
          "websites",
          "contacts",
          "maintenance_plans",
          "service_lines",
          "tickets",
          "employees",
          "knowledge_documents",
          "ai_conversations",
          "audit_logs",
        ].map((t) => (
          <span key={t} style={{ whiteSpace: "nowrap" }}>
            <code style={{ color: "#666" }}>{t}</code>{" "}
            <a href={`/api/admin/export?table=${t}&format=csv`} style={{ color: "#06c" }}>
              csv
            </a>{" "}
            <a href={`/api/admin/export?table=${t}&format=json`} style={{ color: "#06c" }}>
              json
            </a>
          </span>
        ))}
      </div>

      <h3 style={{ fontSize: 14, marginTop: 26, marginBottom: 4 }}>Import</h3>
      <p style={sub}>
        <strong>There is deliberately no CSV upload here</strong>, and it is worth saying why rather
        than leaving a gap. Every table in this database has foreign keys, generated columns and
        triggers — <code>websites.domain</code> is computed from the URL, a super admin&apos;s role is
        refused by the database itself, renewal history must stay one row per contract period. A
        generic importer either ignores all of that and corrupts things quietly, or reimplements it
        and drifts from the real rules within a month.
      </p>
      <p style={sub}>
        What people actually need is already here and safer for it: <Link href="/admin/people">bulk
        role assignment</Link> on People, <Link href="/admin/knowledge">add a document</Link> on
        Knowledge, and the sync scripts for anything at scale — each of which has a dry run, a
        report, and fifteen integrity checks that run afterwards and exit non-zero. If a specific
        bulk change is needed regularly, that is worth building as its own action with its own
        checks, not as a spreadsheet that can write anywhere.
      </p>

      {/* ---- Audit ---- */}
      <h2 style={h2}>Audit log</h2>
      <p style={sub}>
        Every write anything made — syncs, role changes, group approvals, prompt edits, model and
        knowledge changes. The twenty most recent are below;{" "}
        <Link href="/admin/platform/audit">the full log is filterable by table, person and action</Link>.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
        <thead>
          <tr>
            {["When", "Who", "What", "Detail"].map((h) => (
              <th key={h} style={th}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(audit ?? []).map((a) => (
            <tr key={a.id}>
              <td style={{ ...cell, paddingLeft: 0, color: "#666", fontSize: 12, whiteSpace: "nowrap" }}>
                {when(a.created_at)}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 12 }}>
                {a.actor_id}
                <div style={{ color: "#aaa", fontSize: 11 }}>{a.actor_type}</div>
              </td>
              <td style={{ ...cell, fontSize: 12 }}>
                {a.action} <span style={{ color: "#888" }}>{a.entity_table}</span>
              </td>
              <td
                style={{
                  ...cell,
                  color: "#777",
                  fontSize: 11,
                  fontFamily: "ui-monospace, monospace",
                  maxWidth: 380,
                  overflowWrap: "anywhere",
                }}
              >
                {a.metadata ? JSON.stringify(a.metadata).slice(0, 160) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p style={{ marginTop: 32, fontSize: 12, color: "#888", maxWidth: 760, lineHeight: 1.7 }}>
        <strong>Read-only for now.</strong> The actions that belong here — trigger a backup, re-run a
        sync, rotate a credential — need somewhere to execute, which is the server that does not exist
        yet. <code>npm run backup</code> works from a terminal today. See{" "}
        <Link href="/admin/assistants/mira">MIRA</Link> for anything that is per-assistant rather than
        shared.
      </p>
    </>
  );
}
