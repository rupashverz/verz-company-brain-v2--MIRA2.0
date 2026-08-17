import Link from "next/link";
import { notFound } from "next/navigation";
import { supabaseService } from "@/lib/supabase";
import { getAssistantConfig } from "@/lib/brain/assistant-config";
import { GroupsTable } from "./groups-table";
import { ConfigEditor } from "./config-editor";
import { requireAdmin } from "@/lib/admin/guard";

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
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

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

  // ---- This assistant's own numbers ---------------------------------------
  //
  // Rupash asked for a dashboard per agent as well as the main one: "on MIRA
  // Dashboard, on TINA Dashboard etc." The Overview answers "how is the whole
  // thing doing"; this answers "how is THIS one doing", which is a different
  // question the moment there is more than one assistant.
  //
  // Scoped by CHANNEL, not by assistant key, because `ai_conversations` records
  // which door a question came in by and not which assistant answered it —
  // today those are the same thing (MIRA is the only assistant) and one day
  // they will not be. Written this way so the day it stops being true, this
  // reports nothing rather than reporting another assistant's numbers as this
  // one's. A wrong number is worse than a missing one.
  // `channels.kind` already holds exactly the values `ai_conversations.channel`
  // uses — 'lark' and 'web'. The first version mapped anything non-Lark to
  // "web_ui", which matches nothing, so every web question was silently
  // dropped and this page reported $0.00 against 33 questions while the
  // Overview showed $1.93. Caught by reading the rendered page and noticing the
  // two disagreed, not by anything failing.
  const channelKeys = (channels ?? []).map((c) => c.kind);
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const [{ data: convos }, { data: traces }] = await Promise.all([
    supabase
      .from("ai_conversations")
      .select("id, model_used, cost_usd, latency_ms, rating, requested_by_employee_id, created_at")
      .in("channel", channelKeys.length ? channelKeys : ["__none__"])
      .gte("created_at", since30),
    supabase.from("tool_calls").select("tool_name, ok, result_rows, duration_ms").gte("created_at", since30),
  ]);

  const week = (convos ?? []).filter((c) => c.created_at >= since7);
  const weekCost = week.reduce((n, c) => n + Number(c.cost_usd ?? 0), 0);
  const latencies = week.map((c) => c.latency_ms).filter((n): n is number => n != null).sort((a, b) => a - b);
  const medianLatency = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  const byModel = new Map<string, number>();
  for (const c of convos ?? []) byModel.set(c.model_used, (byModel.get(c.model_used) ?? 0) + 1);
  const unhappy = (convos ?? []).filter((c) => c.rating === -1).length;
  const helpful = (convos ?? []).filter((c) => c.rating === 1).length;

  const toolStats = new Map<string, { calls: number; empty: number; errors: number }>();
  for (const t of traces ?? []) {
    let s = toolStats.get(t.tool_name);
    if (!s) toolStats.set(t.tool_name, (s = { calls: 0, empty: 0, errors: 0 }));
    s.calls++;
    if (!t.ok) s.errors++;
    else if (t.result_rows === 0) s.empty++;
  }

  // Which prompt is live, and was it ever tested? The single most useful thing
  // to know about an assistant that has an editable prompt.
  const livePrompt = assistant.live_prompt_version_id
    ? (
        await supabase
          .from("assistant_prompt_versions")
          .select("eval_status, eval_score, eval_total, eval_ran_at, changed_at")
          .eq("id", assistant.live_prompt_version_id)
          .maybeSingle()
      ).data
    : null;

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
  const statCard: React.CSSProperties = { border: "1px solid #eee", borderRadius: 8, padding: "14px 16px", minWidth: 170, flex: "1 1 170px" };
  const statBig: React.CSSProperties = { fontSize: 26, fontWeight: 600, lineHeight: 1.1 };
  const statLabel: React.CSSProperties = { fontSize: 12, color: "#888", marginTop: 4 };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>
        {assistant.name}{" "}
        <span style={{ fontSize: 12, color: assistant.status === "active" ? "#0a7" : "#b00", fontWeight: 400 }}>
          {assistant.status}
        </span>
      </h1>
      <p style={sub}>{assistant.description}</p>

      {/* ---- This assistant's numbers ---- */}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 18 }}>
        <div style={statCard}>
          <div style={statBig}>{week.length}</div>
          <div style={statLabel}>
            questions this week · {new Set(week.map((c) => c.requested_by_employee_id).filter(Boolean)).size} people
          </div>
        </div>
        <div style={statCard}>
          <div style={statBig}>${weekCost.toFixed(2)}</div>
          <div style={statLabel}>this week{week.length ? ` · $${(weekCost / week.length).toFixed(3)} an answer` : ""}</div>
        </div>
        <div style={statCard}>
          <div style={statBig}>{medianLatency != null ? `${(medianLatency / 1000).toFixed(1)}s` : "—"}</div>
          <div style={statLabel}>median answer time</div>
        </div>
        <div style={{ ...statCard, borderColor: unhappy ? "#f0cfcf" : "#eee" }}>
          <div style={{ ...statBig, color: unhappy ? "#b00" : "#111" }}>
            {helpful}
            <span style={{ fontSize: 15, color: "#aaa", fontWeight: 400 }}> / {unhappy}</span>
          </div>
          <div style={statLabel}>helpful / unhelpful, 30 days</div>
        </div>
      </div>

      {/* The live prompt's test result, right at the top. It is the single
          thing most worth knowing about an assistant whose prompt is editable:
          a bad edit does not throw, the answers just quietly get worse. */}
      {livePrompt && (
        <p
          style={{
            fontSize: 13,
            marginTop: 14,
            padding: "8px 14px",
            borderRadius: 6,
            maxWidth: 900,
            background:
              livePrompt.eval_status === "passed" ? "#f2fbf6" : livePrompt.eval_status === "failed" ? "#fdf2f2" : "#fbf8ef",
            border: `1px solid ${
              livePrompt.eval_status === "passed" ? "#cbe9d8" : livePrompt.eval_status === "failed" ? "#f0cfcf" : "#eadfc0"
            }`,
          }}
        >
          <strong>The live prompt</strong>{" "}
          {livePrompt.eval_status === "passed"
            ? `passed ${livePrompt.eval_score}/${livePrompt.eval_total} on ${livePrompt.eval_ran_at?.slice(0, 10)}.`
            : livePrompt.eval_status === "failed"
              ? `FAILED ${livePrompt.eval_score}/${livePrompt.eval_total} and is answering questions right now.`
              : "has never been tested, and is answering questions right now."}
        </p>
      )}

      {/* Which model actually answered, and how each tool behaved. Both are
          things you can only learn from what happened, not from configuration —
          the model mix reveals whether routing is doing anything, and a tool
          that comes back EMPTY is a different problem from one that errors. */}
      <div style={{ display: "flex", gap: 32, flexWrap: "wrap", marginTop: 18, fontSize: 12, color: "#666" }}>
        <div>
          <strong style={{ color: "#111" }}>Models used, 30 days</strong>
          {[...byModel.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => (
            <div key={m}>
              <code>{m}</code> — {n}
            </div>
          ))}
          {byModel.size === 0 && <div>nothing yet</div>}
        </div>
        <div>
          <strong style={{ color: "#111" }}>Tools, 30 days</strong>
          {[...toolStats.entries()].sort((a, b) => b[1].calls - a[1].calls).map(([t, s]) => (
            <div key={t}>
              <code>{t}</code> — {s.calls} calls
              {s.empty > 0 && <span style={{ color: "#c60" }}>, {s.empty} found nothing</span>}
              {s.errors > 0 && <span style={{ color: "#b00" }}>, {s.errors} errored</span>}
            </div>
          ))}
          {toolStats.size === 0 && <div>nothing yet</div>}
        </div>
      </div>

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
