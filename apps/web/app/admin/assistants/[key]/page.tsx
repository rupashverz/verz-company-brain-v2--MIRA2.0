import Link from "next/link";
import { refreshSettings, settingOrEnv, settingSource } from "@/lib/settings";
import { notFound } from "next/navigation";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { cn, when, whenDate } from "@/lib/ui";
import { PageHeader, SectionHeader } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, TBody, TR, TD } from "@/components/ui/table";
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
    .select("key, name, description, status, introduction, spend_cap_usd, live_prompt_version_id")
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
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();

  // SCOPED BY AGENT, NOT BY DOOR (15.1.5).
  //
  // This used to filter `.in("channel", channels.kind)`. Measured against live
  // on 2026-08-23: api 522, lark 60, web 4 — and no `channels` row has kind
  // 'api', so 522 of 586 conversations were silently dropped and this page
  // reported on 64. The comment beside it claimed `channels.kind` "already
  // holds exactly the values `ai_conversations.channel` uses"; `api` grew
  // afterwards, from evals and machine callers.
  //
  // The old reasoning was right for its time: the table recorded which DOOR a
  // question came in by and not which agent answered, so the door was the only
  // available proxy. 0092 ended that — `assistant_key` records the agent
  // directly, which is what this page is actually asking about.
  const [{ data: convos }, { data: traces }, { data: unattributed }] = await Promise.all([
    supabase
      .from("ai_conversations")
      .select("id, model_used, cost_usd, latency_ms, rating, requested_by_employee_id, created_at")
      .eq("assistant_key", key)
      .gte("created_at", since30),
    // Was completely unscoped, so it rendered the WHOLE DEPLOYMENT's tool calls
    // as this agent's. 0092 added the column for exactly this and `writeTrace`
    // never set it — 0 of 494 rows — so it is populated from this commit on.
    supabase
      .from("tool_calls")
      .select("tool_name, ok, result_rows, duration_ms")
      .eq("assistant_key", key)
      .gte("created_at", since30),
    // Rows in the window carrying NO agent at all: everything written before
    // 0092, one day ago. Counted so the page can say how much it is not
    // showing. Hiding 482 rows silently is a different wrong number from
    // showing 64 — "unattributable" is not "zero", the same rule that stops
    // unrated feedback being folded into neutral.
    supabase
      .from("ai_conversations")
      .select("id")
      .is("assistant_key", null)
      .gte("created_at", since30),
  ]);

  const unattributedCount = (unattributed ?? []).length;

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

  // Read the DM policy THROUGH THE SAME RESOLVER THE WEBHOOK USES, and show
  // where the answer came from (15.0.7).
  //
  // This used to read `process.env` directly, to stop an unset env var
  // rendering as "restricted" while the bot answered everyone. That guarded the
  // right thing, and then 0061 opened the other direction: enforcement is
  // `settingOrEnv`, which reads the SETTINGS TABLE first, so a list configured
  // there left this screen showing a red "open" badge while the allowlist was
  // live and refusing people.
  //
  // Worse than the bug it replaced, because of what it invites: somebody acting
  // on that badge sets `MIRA_DM_ALLOWED_OPEN_IDS` in Vercel, enforcement keeps
  // reading the table, and now there are two allowlists with one of them inert.
  //
  // `refreshSettings` primes the cache the resolver reads, the same way the
  // platform settings screen and the webhook both do.
  await refreshSettings(true);
  const dmAllowed = settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const dmPolicy = {
    mode: dmAllowed.length ? "allowlist" : "open",
    allowed: dmAllowed,
    // "database" | "environment" | "default" — the provenance 15.0.7 asks for.
    // Without it, "restricted" is a claim with no way to check it, and the next
    // person to change the list has to guess which of the two places wins.
    source: settingSource("MIRA_DM_ALLOWED_OPEN_IDS"),
  };

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {assistant.name}
            <Badge tone={assistant.status === "active" ? "success" : "danger"}>
              {assistant.status}
            </Badge>
          </span>
        }
        description={assistant.description}
      />

      {/* ---- This assistant's numbers ---- */}
      <StatRow>
        <Stat
          value={week.length}
          label="questions this week"
          note={`${new Set(week.map((c) => c.requested_by_employee_id).filter(Boolean)).size} people asked`}
        />
        <Stat
          value={`$${weekCost.toFixed(2)}`}
          label="this week"
          note={week.length ? `$${(weekCost / week.length).toFixed(3)} an answer` : undefined}
        />
        <Stat
          value={medianLatency != null ? `${(medianLatency / 1000).toFixed(1)}s` : "—"}
          label="median answer time"
        />
        <Stat
          value={helpful}
          secondary={`/ ${unhappy}`}
          label="helpful / unhelpful, 30 days"
          tone={unhappy ? "danger" : "neutral"}
        />
      </StatRow>

      {/* WHAT THIS PAGE IS NOT SHOWING (15.1.5).
          Rendered rather than merely computed — a count that exists in the code
          and not on the screen is the same defect as a column nothing reads.
          These are turns in the window with no `assistant_key`: everything
          written before migration 0092. They are not this agent's and not
          anyone else's; they are unattributable, which is a third thing and
          must not read as zero. */}
      {unattributedCount > 0 && (
        <p className="mt-2 max-w-[78ch] text-xs leading-relaxed text-muted-foreground">
          <b>{unattributedCount}</b> further turn{unattributedCount === 1 ? "" : "s"} in the last 30
          days {unattributedCount === 1 ? "is" : "are"} not counted above. They predate per-agent
          attribution (migration 0092, 2026-08-21) and carry no agent, so they cannot be assigned to
          this one or to any other. This page used to scope by CHANNEL instead, which silently
          dropped every <code>api</code> turn — 522 of 586 — and reported on the rest without saying
          so.
        </p>
      )}

      {/* The live prompt's test result, right at the top. It is the single
          thing most worth knowing about an assistant whose prompt is editable:
          a bad edit does not throw, the answers just quietly get worse. */}
      {livePrompt && (
        <div
          className={cn(
            "mt-4 flex max-w-4xl items-start gap-2 rounded-lg border px-3 py-2 text-[13px]",
            livePrompt.eval_status === "passed"
              ? "border-success/30 bg-success-muted"
              : livePrompt.eval_status === "failed"
                ? "border-danger/30 bg-danger-muted"
                : "border-warning/40 bg-warning-muted"
          )}
        >
          {livePrompt.eval_status === "passed" ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
          ) : (
            <AlertTriangle
              className={cn(
                "mt-0.5 size-4 shrink-0",
                livePrompt.eval_status === "failed" ? "text-danger" : "text-warning-foreground"
              )}
            />
          )}
          <span>
            <strong>The live prompt</strong>{" "}
            {livePrompt.eval_status === "passed"
              ? `passed ${livePrompt.eval_score}/${livePrompt.eval_total} on ${whenDate(livePrompt.eval_ran_at)}.`
              : livePrompt.eval_status === "failed"
                ? `failed ${livePrompt.eval_score}/${livePrompt.eval_total} and is answering questions right now.`
                : "has never been tested, and is answering questions right now."}
          </span>
        </div>
      )}

      {/* Which model actually answered, and how each tool behaved. Both are
          things you can only learn from what happened, not from configuration —
          the model mix reveals whether routing is doing anything, and a tool
          that comes back EMPTY is a different problem from one that errors. */}
      <div className="mt-4 grid gap-4 text-xs text-muted-foreground sm:grid-cols-2 lg:max-w-3xl">
        <div className="rounded-lg border bg-card p-3">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
            Models used, 30 days
          </div>
          {[...byModel.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([m, n]) => (
              <div key={m}>
                <code>{m}</code> — <span className="tabular">{n}</span>
              </div>
            ))}
          {byModel.size === 0 && <div>nothing yet</div>}
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
            Tools, 30 days
          </div>
          {[...toolStats.entries()]
            .sort((a, b) => b[1].calls - a[1].calls)
            .map(([t, s]) => (
              <div key={t}>
                <code>{t}</code> — {s.calls} calls
                {s.empty > 0 && (
                  <span className="text-warning-foreground">, {s.empty} found nothing</span>
                )}
                {s.errors > 0 && <span className="text-danger">, {s.errors} errored</span>}
              </div>
            ))}
          {toolStats.size === 0 && <div>nothing yet</div>}
        </div>
      </div>

      {/* ---- Channels: the sister arrangement ---- */}
      <SectionHeader
        title="Channels"
        description="One assistant, reached two ways. Both share this page’s prompt, tools and permissions — a person’s access does not change with the door they came in by."
      />
      <TableWrap className="max-w-3xl">
        <Table>
          <TBody>
            {(channels ?? []).map((c) => (
              <TR key={c.key}>
                <TD className="font-medium">{c.name}</TD>
                <TD className="text-muted-foreground">{c.kind}</TD>
                <TD>
                  <Badge tone={c.status === "active" ? "success" : "danger"}>{c.status}</Badge>
                </TD>
                <TD className="text-xs text-muted-foreground">
                  {c.kind === "lark"
                    ? `${
                        dmPolicy.mode === "allowlist"
                          ? `Direct messages restricted to ${dmPolicy.allowed.length} person${dmPolicy.allowed.length === 1 ? "" : "s"}`
                          : "Direct messages are OPEN to the whole tenant"
                      }; groups need approval below.`
                    : "Web sign-in, same roles and capabilities."}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>

      {/* ---- Groups: the actionable one ---- */}
      <SectionHeader title="Group chats" description={
        <>
          Where {assistant.name} is allowed to work. A group that isn&apos;t approved gets refused,
          including one nobody has decided about yet — so adding {assistant.name} to a chat is a
          request, not an action. When someone without Administration adds it, {assistant.name} says
          so and leaves, and the attempt is recorded here.
        </>
      } />
      <GroupsTable
        assistantKey={key}
        assistantName={assistant.name}
        chats={(chats ?? []).map((c) => ({ ...c, added_by_name: nameByOpenId[c.added_by_open_id ?? ""] ?? null }))}
      />

      {/* ---- Data sources ---- */}
      <SectionHeader
        title="Data sources"
        description={`What ${assistant.name} reads. All read-only: nothing is ever written back to Laravel, Lark or Freshdesk.`}
      />
      <TableWrap className="max-w-3xl">
        <Table>
          <TBody>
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
              <TR key={s.connection_key}>
                <TD className="font-medium">{c?.name ?? s.connection_key}</TD>
                <TD className="text-muted-foreground">{c?.schedule ?? "manual"}</TD>
                <TD className="text-xs text-muted-foreground">
                  {c?.last_run_at ? `last ran ${when(c.last_run_at)}` : "never run"}
                </TD>
                <TD>
                  {c?.last_run_status ? (
                    <Badge tone={c.last_run_status === "ok" ? "success" : "danger"}>
                      {c.last_run_status}
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TD>
              </TR>
            );
          })}
          {!sources?.length && (
            <TR>
              <TD className="text-muted-foreground">No sources linked.</TD>
            </TR>
          )}
          </TBody>
        </Table>
      </TableWrap>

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

      <p className="mt-8 text-xs text-muted-foreground">
        Reachable by {(roles ?? []).length} role{(roles ?? []).length === 1 ? "" : "s"} · see{" "}
        <Link href="/admin/roles" className="text-brand hover:underline">
          Roles
        </Link>{" "}
        {assistant.spend_cap_usd ? ` · spend cap $${assistant.spend_cap_usd}` : ""}
      </p>
    </>
  );
}
