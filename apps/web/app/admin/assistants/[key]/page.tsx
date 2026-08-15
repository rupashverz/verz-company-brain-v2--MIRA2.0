import Link from "next/link";
import { notFound } from "next/navigation";
import { supabaseService } from "@/lib/supabase";
import { GroupsTable } from "./groups-table";

export const dynamic = "force-dynamic";

/**
 * One assistant, everything about it on one page.
 *
 * Rupash's information architecture, in his words: "data source, syncs etc are
 * more or less depends per agent and should be within the interface of agent
 * detail page not on the dashboard of admin portal... for MIRA and MIRA-Web
 * make some kind of sister arrangement."
 *
 * So this is the per-assistant page and the route is `[key]`, not `/mira`. TIRA
 * is a row, not a new page — the moment a second assistant means copying a
 * file, the two drift and one of them silently stops being maintained.
 *
 * The sister arrangement is the Channels block: MIRA and MIRA-Web are one
 * assistant reached two ways, sharing a prompt, a toolset and a set of
 * permissions. Modelling them as two assistants would mean answering every
 * question about access twice and eventually differently.
 */
export default async function AssistantPage({ params }: { params: { key: string } }) {
  const supabase = supabaseService();
  const key = params.key;

  const { data: assistant } = await supabase
    .from("assistants")
    .select("key, name, description, status, introduction, model_profile, spend_cap_usd")
    .eq("key", key)
    .maybeSingle();

  if (!assistant) notFound();

  const [{ data: channels }, { data: chats }, { data: sources }, { data: tools }, { data: roles }] =
    await Promise.all([
      supabase.from("channels").select("key, kind, name, status").eq("assistant_key", key).order("kind"),
      supabase
        .from("assistant_chats")
        .select("chat_id, name, status, added_by_open_id, added_at, message_count, last_message_at, note")
        .eq("assistant_key", key)
        .order("added_at", { ascending: false }),
      supabase
        .from("assistant_sources")
        .select("connection_key, connections(name, kind, status, schedule, last_run_at, last_run_status)")
        .eq("assistant_key", key),
      supabase.from("assistant_tools").select("tool_name, permission_key, enabled").eq("assistant_key", key),
      supabase.from("role_assistants").select("role_key").eq("assistant_key", key),
    ]);

  // Resolve who added each group, in one query rather than per row.
  const addedByIds = [...new Set((chats ?? []).map((c) => c.added_by_open_id).filter(Boolean))];
  const { data: adders } = addedByIds.length
    ? await supabase.from("employees").select("lark_open_id, full_name").in("lark_open_id", addedByIds)
    : { data: [] };
  const nameByOpenId = Object.fromEntries((adders ?? []).map((a) => [a.lark_open_id, a.full_name]));

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 40, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "#666", fontSize: 13, marginTop: 0, maxWidth: 720, lineHeight: 1.6 };
  const cell: React.CSSProperties = { padding: "8px 12px", borderTop: "1px solid #eee", fontSize: 13 };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>
        {assistant.name}{" "}
        <span style={{ fontSize: 12, color: assistant.status === "active" ? "#0a7" : "#b00", fontWeight: 400 }}>
          {assistant.status}
        </span>
      </h1>
      <p style={sub}>{assistant.description}</p>

      {/* ---- Channels: the sister arrangement ---- */}
      <h2 style={h2}>Channels</h2>
      <p style={sub}>
        One assistant, reached two ways. Both share this page&apos;s prompt, tools and permissions — a
        person&apos;s access does not change with the door they came in by.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12 }}>
        <tbody>
          {(channels ?? []).map((c) => (
            <tr key={c.key}>
              <td style={{ ...cell, paddingLeft: 0, fontWeight: 500 }}>{c.name}</td>
              <td style={{ ...cell, color: "#666" }}>{c.kind}</td>
              <td style={{ ...cell, color: c.status === "active" ? "#0a7" : "#b00" }}>{c.status}</td>
              <td style={{ ...cell, color: "#888", fontSize: 12 }}>
                {c.kind === "lark"
                  ? "Direct messages restricted to Rupash; groups need approval below."
                  : "Web sign-in, same roles and capabilities."}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ---- Groups: the actionable one ---- */}
      <h2 style={h2}>Group chats</h2>
      <p style={sub}>
        Where {assistant.name} is allowed to work. A group that isn&apos;t approved gets refused, including
        one nobody has decided about yet — so adding {assistant.name} to a chat is a request, not an
        action. When someone without Administration adds it, {assistant.name} says so and leaves, and the
        attempt is recorded here.
      </p>
      <GroupsTable
        assistantKey={key}
        assistantName={assistant.name}
        chats={(chats ?? []).map((c) => ({ ...c, added_by_name: nameByOpenId[c.added_by_open_id ?? ""] ?? null }))}
      />

      {/* ---- Data sources ---- */}
      <h2 style={h2}>Data sources</h2>
      <p style={sub}>
        What {assistant.name} reads. All read-only: nothing is ever written back to Laravel, Lark or
        Freshdesk.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12 }}>
        <tbody>
          {(sources ?? []).map((s) => {
            const c = s.connections as unknown as {
              name?: string;
              kind?: string;
              status?: string;
              schedule?: string;
              last_run_at?: string;
              last_run_status?: string;
            } | null;
            return (
              <tr key={s.connection_key}>
                <td style={{ ...cell, paddingLeft: 0, fontWeight: 500 }}>{c?.name ?? s.connection_key}</td>
                <td style={{ ...cell, color: "#666" }}>{c?.schedule ?? "manual"}</td>
                <td style={{ ...cell, color: "#666" }}>
                  {c?.last_run_at ? `last ran ${c.last_run_at.slice(0, 16).replace("T", " ")}` : "never run"}
                </td>
                <td
                  style={{
                    ...cell,
                    color: c?.last_run_status === "ok" ? "#0a7" : c?.last_run_status ? "#b00" : "#999",
                  }}
                >
                  {c?.last_run_status ?? "—"}
                </td>
              </tr>
            );
          })}
          {!sources?.length && (
            <tr>
              <td style={{ ...cell, paddingLeft: 0, color: "#999" }}>No sources linked.</td>
            </tr>
          )}
        </tbody>
      </table>

      {/* ---- Tools ---- */}
      <h2 style={h2}>Tools</h2>
      <p style={sub}>
        Each tool is gated by a permission, and a permission belongs to a capability. That indirection is
        what lets a new tool join an existing capability — every role that already has it picks the tool
        up, and the <Link href="/admin/roles">Roles</Link> matrix does not need revisiting.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12 }}>
        <tbody>
          {(tools ?? []).map((t) => (
            <tr key={t.tool_name}>
              <td style={{ ...cell, paddingLeft: 0, fontFamily: "ui-monospace, monospace", fontSize: 12 }}>
                {t.tool_name}
              </td>
              <td style={{ ...cell, color: "#666", fontSize: 12 }}>{t.permission_key}</td>
              <td style={{ ...cell, color: t.enabled ? "#0a7" : "#999" }}>
                {t.enabled ? "enabled" : "off"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p style={{ marginTop: 28, fontSize: 12, color: "#888" }}>
        Reachable by {(roles ?? []).length} role{(roles ?? []).length === 1 ? "" : "s"} · model profile{" "}
        <code>{assistant.model_profile ?? "default"}</code>
        {assistant.spend_cap_usd ? ` · spend cap $${assistant.spend_cap_usd}` : ""}
      </p>
    </>
  );
}
