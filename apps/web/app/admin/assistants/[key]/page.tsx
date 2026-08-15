import Link from "next/link";
import { notFound } from "next/navigation";
import { supabaseService } from "@/lib/supabase";
import { getAssistantConfig } from "@/lib/brain/assistant-config";
import { GroupsTable } from "./groups-table";
import { ConfigEditor } from "./config-editor";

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
    .select("key, name, description, status, introduction, model_profile, spend_cap_usd, live_prompt_version_id")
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

  // The prompt and introduction actually in force, and whether each is an
  // override or the built-in — resolved by the same function the reasoner uses,
  // so this screen cannot show something different from what MIRA is running.
  const config = await getAssistantConfig(supabase, key);

  const { data: versions } = await supabase
    .from("assistant_prompt_versions")
    .select(
      "id, changed_at, changed_by, system_prompt, introduction, eval_status, eval_score, eval_total, eval_ran_at"
    )
    .eq("assistant_key", key)
    .order("changed_at", { ascending: false })
    .limit(20);

  const authorIds = [...new Set((versions ?? []).map((v) => v.changed_by).filter(Boolean))];
  const { data: authors } = authorIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", authorIds)
    : { data: [] };
  const versionAuthors = Object.fromEntries((authors ?? []).map((a) => [a.id, a.full_name]));

  // Read the DM policy where it actually lives, rather than describing what it
  // is supposed to be. An env var that was never set would otherwise render as
  // "restricted" on a screen while the bot answered everyone.
  const dmAllowed = (process.env.MIRA_DM_ALLOWED_OPEN_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const dmPolicy = { mode: dmAllowed.length ? "allowlist" : "open", allowed: dmAllowed };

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

      {/* ---- Prompt, introduction, tools, DM policy ---- */}
      <ConfigEditor
        assistantKey={key}
        assistantName={assistant.name}
        systemPrompt={config.systemPrompt}
        introduction={config.introduction}
        promptSource={config.promptSource}
        introductionSource={config.introductionSource}
        tools={tools ?? []}
        versions={(versions ?? []).map((v) => ({
          id: v.id,
          changed_at: v.changed_at,
          changed_by_name: versionAuthors[v.changed_by ?? ""] ?? null,
          system_prompt: v.system_prompt,
          introduction: v.introduction,
          eval_status: v.eval_status,
          eval_score: v.eval_score,
          eval_total: v.eval_total,
          eval_ran_at: v.eval_ran_at,
          // Read from the pointer, not inferred as "the newest row". They are
          // the same version until the first revert, and different afterwards —
          // which is exactly when somebody is relying on this screen.
          is_live: v.id === assistant.live_prompt_version_id,
        }))}
        dmPolicy={dmPolicy}
      />

      <p style={{ marginTop: 36, fontSize: 12, color: "#888" }}>
        Reachable by {(roles ?? []).length} role{(roles ?? []).length === 1 ? "" : "s"} · see{" "}
        <Link href="/admin/roles">Roles</Link> · model profile{" "}
        <code>{assistant.model_profile ?? "default"}</code>
        {assistant.spend_cap_usd ? ` · spend cap $${assistant.spend_cap_usd}` : ""}
      </p>
    </>
  );
}
