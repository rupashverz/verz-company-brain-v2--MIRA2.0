import Link from "next/link";
import { supabaseService } from "@/lib/supabase";

export const dynamic = "force-dynamic";

/**
 * Overview — what is wrong right now, and nothing else.
 *
 * Deliberately not a wall of statistics. A dashboard that shows twenty
 * healthy numbers trains you to stop reading it, and then the one that turns
 * red goes unnoticed. Everything here either needs a decision or is a
 * standing risk.
 */
export default async function AdminOverview() {
  const supabase = supabaseService();

  const count = async (table: string, filter?: (q: never) => never) => {
    let q = supabase.from(table).select("*", { count: "exact", head: true });
    if (filter) q = filter(q as never);
    const { count: n } = await q;
    return n ?? 0;
  };

  const [people, roles, assistants, channels, conversations] = await Promise.all([
    count("employees"),
    count("roles"),
    count("assistants"),
    count("channels"),
    count("ai_conversations"),
  ]);

  // Anything that is not a clean 'ok', INCLUDING never-run. A sync that has
  // never run is not healthy just because it has no bad status to report.
  const { data: connections } = await supabase
    .from("connections")
    .select("key, name, schedule, last_run_status, last_run_summary")
    .order("key");
  const unhealthy = (connections ?? []).filter((c) => c.last_run_status !== "ok");

  const { count: refusals } = await supabase
    .from("lark_events")
    .select("*", { count: "exact", head: true })
    .eq("status", "rejected");
  const refusalCount = refusals ?? 0;

  const accessMode = process.env.BRAIN_ACCESS_MODE === "whitelist" ? "whitelist" : "allow_all";

  const Stat = ({ label, value, href }: { label: string; value: string | number; href?: string }) => (
    <div style={{ border: "1px solid #e5e5e5", borderRadius: 6, padding: "14px 16px", minWidth: 150 }}>
      <div style={{ fontSize: 22, fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 12, color: "#666", marginTop: 2 }}>
        {href ? <Link href={href}>{label}</Link> : label}
      </div>
    </div>
  );

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Overview</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14 }}>
        What needs attention. Everything healthy is deliberately not listed.
      </p>

      {accessMode === "allow_all" && (
        <div
          style={{
            border: "1px solid #e0a800",
            background: "#fff9e6",
            borderRadius: 6,
            padding: "14px 16px",
            margin: "20px 0",
            fontSize: 14,
            lineHeight: 1.6,
          }}
        >
          <strong>Access control is built but not switched on.</strong>
          <div style={{ marginTop: 6, color: "#5a4a00" }}>
            <code>BRAIN_ACCESS_MODE</code> is <code>allow_all</code>, so anyone in the Verz Lark
            tenant who can reach MIRA still gets full answers — the same as v1.0.0. Populate the
            employee directory from Lark first, check it under People, then flip to{" "}
            <code>whitelist</code>. Flipping before the directory is filled would lock out
            everyone except the super admin.
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "20px 0 32px" }}>
        <Stat label="People" value={people} href="/admin/people" />
        <Stat label="Roles" value={roles} href="/admin/roles" />
        <Stat label="Assistants" value={assistants} href="/admin/assistants/mira" />
        <Stat label="Channels" value={channels} />
        <Stat label="Questions asked" value={conversations} />
      </div>

      {/* Syncs that are not healthy. Listed here rather than the full table
          from Platform, because this page's whole premise is that showing
          twenty healthy rows is how the one unhealthy row gets missed. */}
      <h2 style={{ fontSize: 16, marginBottom: 8 }}>Syncs needing attention</h2>
      {unhealthy?.length ? (
        <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%", maxWidth: 900 }}>
          <tbody>
            {unhealthy.map((c) => (
              <tr key={c.key} style={{ borderTop: "1px solid #eee" }}>
                <td style={{ padding: "8px 10px 8px 0", fontWeight: 500, whiteSpace: "nowrap" }}>
                  {c.name}
                </td>
                <td
                  style={{
                    padding: "8px 10px",
                    color: c.last_run_status === "degraded" ? "#c80" : "#b00",
                    whiteSpace: "nowrap",
                  }}
                >
                  {c.last_run_status ?? "never run"}
                </td>
                <td style={{ padding: "8px 10px", color: "#666", fontSize: 12 }}>
                  {c.last_run_summary ?? c.schedule ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ color: "#777", fontSize: 14 }}>Every sync ran cleanly.</p>
      )}

      <p style={{ marginTop: 26, fontSize: 13, color: "#666" }}>
        {refusalCount > 0 ? (
          <>
            <strong>{refusalCount}</strong> request{refusalCount === 1 ? " has" : "s have"} been refused.
            Someone turned away by access control reports it as the bot being broken, so it is worth
            reading <Link href="/admin/platform">what was refused and why</Link> before treating one as a
            fault.
          </>
        ) : (
          <>
            Nothing has been refused. Full question, refusal and audit history is on{" "}
            <Link href="/admin/platform">Platform</Link>.
          </>
        )}
      </p>
    </>
  );
}
