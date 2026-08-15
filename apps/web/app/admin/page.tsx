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

  const { data: recent } = await supabase
    .from("ai_conversations")
    .select("created_at, channel, question, latency_ms")
    .order("created_at", { ascending: false })
    .limit(5);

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

      <h2 style={{ fontSize: 16, marginBottom: 8 }}>Latest questions</h2>
      {recent?.length ? (
        <table style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
          <thead>
            <tr style={{ textAlign: "left", color: "#666" }}>
              <th style={{ padding: "6px 10px 6px 0" }}>When</th>
              <th style={{ padding: "6px 10px" }}>Channel</th>
              <th style={{ padding: "6px 10px" }}>Question</th>
              <th style={{ padding: "6px 10px" }}>Took</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((r, i) => (
              <tr key={i} style={{ borderTop: "1px solid #eee" }}>
                <td style={{ padding: "6px 10px 6px 0", whiteSpace: "nowrap" }}>
                  {r.created_at.slice(0, 16).replace("T", " ")}
                </td>
                <td style={{ padding: "6px 10px" }}>{r.channel}</td>
                <td style={{ padding: "6px 10px" }}>{r.question?.slice(0, 90)}</td>
                <td style={{ padding: "6px 10px", whiteSpace: "nowrap" }}>
                  {r.latency_ms ? `${(r.latency_ms / 1000).toFixed(1)}s` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ color: "#777", fontSize: 14 }}>Nothing asked yet.</p>
      )}
    </>
  );
}
