import Link from "next/link";
import { refreshSettings, settingOrEnv, settingSource } from "@/lib/settings";
import { notFound } from "next/navigation";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { cn, when, whenDate } from "@/lib/ui";
import { PageHeader, SectionHeader } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/panel";
import { TableWrap, Table, TBody, TR, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { getAssistantConfig, promptVersionVerdict } from "@/lib/brain/assistant-config";
import { shortDigest } from "@/lib/brain/prompt-digest";
import { agentsBehind, asChannelKey, type AgentBehindDoor } from "@/lib/brain/channels";
import { ChannelToggle } from "./channel-toggle";
import { IdentitySettings } from "./identity-settings";
import { VersionDiff } from "./version-diff";
import { SourceLinks } from "./source-links";
import { RoleAccess } from "./role-access";
import { GroupsTable } from "./groups-table";
import { EscalationTable } from "./escalation-table";
import { ConfigEditor } from "./config-editor";
import { AgentSettings } from "./agent-settings";
import { requireAdmin } from "@/lib/admin/guard";
// Side-effect import + registeredReasonerKeys, same pairing route.ts's
// save_agent_settings uses — see that file's own comment for why this
// cannot be a hardcoded ['direct','dify'] literal (0110's migration header).
import "@/lib/brain/reasoners";
import { registeredReasonerKeys } from "@/lib/brain/reasoner-interface";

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
 * The sister arrangement is the Channels block: MIRA, MIRA-Web and MIRA-API
 * are three DOORS onto one agent, sharing a prompt, a toolset and a set of
 * permissions. Modelling them as three assistants would mean answering every
 * question about access three times and eventually differently.
 *
 * **A DOOR IS NOT AN AGENT (16.0.5.4).** This paragraph used to say "two ways"
 * and there have been three doors since 0099 — but the wrong number is the
 * small half. Rupash: *"Channel is the door that user/staff will be using and
 * may call the agents (multiple agents) based on the tasks."* So the direction
 * matters: this is an AGENT's page, the Channels block lists DOORS, and the
 * column showing which agent stands behind each one exists because in Phase F
 * that answer stops being "the agent whose page you are on".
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
    .select(
      "key, name, description, status, introduction, spend_cap_usd, live_prompt_version_id, department_key, preferred_tier, fallback_tier, task_ceiling_tier, reasoner_key"
    )
    .eq("key", key)
    .maybeSingle();

  if (!assistant) notFound();

  // 16.F.18 — the department's NAME, for AgentSettings' display line. One
  // row, not the whole table: this page already fetches per-assistant things
  // as their own small queries rather than one large join.
  const { data: department } = await supabase
    .from("departments")
    .select("name")
    .eq("key", assistant.department_key)
    .maybeSingle();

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

  // 2.10.4.5 — who this agent names when it cannot answer. Both queries are
  // needed together: the routes, and the directory the picker offers, because
  // 0054's FK means a route may only ever name somebody who really exists.
  /**
   * Every role, with the two facts that make a grant decision readable: how
   * many capabilities it holds, and how many people are on it.
   *
   * The capability count is what tells an inert role apart from an ungranted
   * one — `suspended` holds nothing, so granting it reach changes nothing real
   * because the capability gate refuses first. Without that number on screen,
   * the two states look identical and the one role that exists to REFUSE would
   * appear to have been handed access.
   */
  const [{ data: allRoles }, { data: allRoleCaps }, { data: roleHeadcount }] = await Promise.all([
    supabase.from("roles").select("key, name, is_system").order("key"),
    supabase.from("role_capabilities").select("role_key"),
    supabase.from("employees").select("role_key"),
  ]);
  const grantedRoleKeys = new Set((roles ?? []).map((r) => r.role_key));
  const capsByRole = new Map<string, number>();
  for (const r of allRoleCaps ?? []) capsByRole.set(r.role_key, (capsByRole.get(r.role_key) ?? 0) + 1);
  const peopleByRole = new Map<string, number>();
  for (const e of roleHeadcount ?? []) {
    if (e.role_key) peopleByRole.set(e.role_key, (peopleByRole.get(e.role_key) ?? 0) + 1);
  }

  // 2.4.5.4 / 2.4.2.3 — the two vocabularies the editors below offer. Both are
  // read from their tables rather than hardcoded: a literal list would drift
  // the first time a connection or a permission is added, and the drift is
  // invisible because the missing entry simply is not offered.
  const [{ data: allConnections }, { data: allPermissions }] = await Promise.all([
    supabase.from("connections").select("key, name").order("name"),
    supabase.from("permissions").select("key, description").order("key"),
  ]);

  const [{ data: escalationRoutes }, { data: activePeople }] = await Promise.all([
    supabase
      .from("escalation_routes")
      .select("id, topic, employee_id, priority, note, active")
      .eq("assistant_key", key)
      .order("topic")
      .order("priority"),
    // SUSPENDED PEOPLE ARE EXCLUDED, and this was found by testing rather than
    // reasoned out. The first version filtered on `active` alone and offered
    // **Prem Dotsquares** — one of 5 suspended accounts, all of them the
    // outside agencies CLAUDE.md's sync rule deliberately parks there
    // (`@dotsquares.com`, `@expericia.com`).
    //
    // `active` and `suspended` are different facts, and this is the screen
    // where conflating them does visible damage: **inactive means NOT HERE,
    // suspended means here but not allowed.** A suspended account is a real,
    // present person — so they pass an `active` filter — who may not use the
    // Brain at all. Naming one as an escalation target has MIRA telling a Verz
    // colleague to go and ask somebody at another company.
    supabase
      .from("employees")
      .select("id, full_name")
      .eq("active", true)
      .neq("role_key", "suspended")
      .not("full_name", "is", null)
      .order("full_name"),
  ]);

  /**
   * ── 2.4.5.5 — HOW MANY ROWS EACH SOURCE ACTUALLY PUT HERE ────────────────
   *
   * The panel below has always shown when a sync last RAN and whether it
   * succeeded. Neither answers the question somebody actually has when a
   * client looks wrong: did anything arrive. A sync that runs nightly, exits
   * zero and writes nothing looks identical to a healthy one on this screen —
   * the same shape as an erroring tool and an empty one being
   * indistinguishable, which CLAUDE.md already records costing four bugs.
   *
   * The mapping lives here rather than in the database because it is a fact
   * about what each SCRIPT writes, and the scripts are in this repository. A
   * connection with no entry shows no count rather than a zero: "not counted
   * here" and "empty" are different, and only one of them is alarming.
   */
  const SOURCE_ROW_TABLE: Record<string, string> = {
    laravel: "maintenance_plans",
    lark: "service_lines",
    freshdesk: "tickets",
    lark_wiki: "knowledge_documents",
    lark_directory: "employees",
  };
  const sourceCounts = new Map<string, number | null>(
    await Promise.all(
      (sources ?? []).map(async (src) => {
        const table = SOURCE_ROW_TABLE[src.connection_key as string];
        if (!table) return [src.connection_key as string, null] as [string, number | null];
        const { count } = await supabase.from(table).select("*", { count: "exact", head: true });
        return [src.connection_key as string, count ?? null] as [string, number | null];
      })
    )
  );

  /**
   * ── 2.4.6.2 — REFUSALS, FOR THIS AGENT ───────────────────────────────────
   *
   * `access_refusals` records the CHANNEL, not the assistant — correctly, since
   * a refusal happens at the door before any agent is chosen. So this counts
   * refusals arriving through this agent's own doors, which is the closest
   * true statement the data supports, and the description says so rather than
   * implying the number is per-agent in a stronger sense than it is.
   *
   * Thirty days, because a refusal count with no window only ever grows and
   * therefore stops meaning anything.
   */
  const doorKinds = (channels ?? []).map((c) => c.kind).filter(Boolean) as string[];
  const { count: refusalCount } = doorKinds.length
    ? await supabase
        .from("access_refusals")
        .select("*", { count: "exact", head: true })
        .in("channel", doorKinds)
        .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
    : { count: 0 };

  /**
   * ── 2.4.6.5 — ANSWER QUALITY, FOR THIS AGENT ─────────────────────────────
   *
   * `/admin/platform/quality` has shown ratings platform-wide since 0051.
   * What this page could not say is how THIS agent is doing, which is the only
   * question anybody has while looking at its prompt.
   *
   * ── UNRATED IS NEVER FOLDED INTO NEUTRAL ─────────────────────────────────
   *
   * The headline is **how many were rated at all**, not the ratio between
   * thumbs. Most answers are never rated, so a bare "92% helpful" over twelve
   * ratings out of three hundred questions is a number that lies by omission —
   * the rule 0051 set and this repository has since recorded four times in
   * other shapes (an erroring tool looking like an empty one, absence
   * corroborating nothing).
   *
   * ── AND THE SIGNAL THAT WORKS WITH NO RATINGS AT ALL ─────────────────────
   *
   * A dead end — `search_clients` returning nothing — is a failure whether or
   * not anybody pressed a thumb. It is counted from `tool_calls`, joined on
   * this agent's own conversations, so it is per-agent in the strong sense the
   * refusal count above deliberately is not.
   */
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();

  // Dead ends: a client search that found nobody. `result_rows` is the column
  // that distinguishes a tool that ERRORED from one that returned nothing, and
  // those are different problems — this counts only the second.
  const { count: deadEnds } = await supabase
    .from("tool_calls")
    .select("*", { count: "exact", head: true })
    .eq("tool_name", "search_clients")
    .eq("result_rows", 0)
    .gte("created_at", since30);

  // Resolve who added each group, in one query rather than per row.
  const addedByIds = [...new Set((chats ?? []).map((c) => c.added_by_open_id).filter(Boolean))];
  const { data: adders } = addedByIds.length
    ? await supabase.from("employees").select("lark_open_id, full_name").in("lark_open_id", addedByIds)
    : { data: [] };
  const nameByOpenId = Object.fromEntries((adders ?? []).map((a) => [a.lark_open_id, a.full_name]));

  // WHICH AGENTS EACH DOOR REACHES (16.0.5.4).
  //
  // Resolved from the door, not assumed to be this page's agent. That is the
  // whole distinction: this page is an AGENT's page, the block below lists
  // DOORS, and "the door opens onto exactly the agent whose page you are on"
  // is true today and is the assumption Phase F removes — Maintenance alone
  // puts seven agents behind the Lark door.
  //
  // Costs one query per door (three) rather than a join, because the door →
  // agent direction is about to stop being one-to-one and a hand-rolled join
  // here would be the thing that has to be unpicked.
  const agentsByDoor = new Map<string, AgentBehindDoor[] | null>(
    await Promise.all(
      (channels ?? []).map(
        async (c) =>
          [c.key, await agentsBehind(supabase, asChannelKey(c.key))] as [
            string,
            AgentBehindDoor[] | null,
          ]
      )
    )
  );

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
  // THIS PARAGRAPH USED TO SAY THE OPPOSITE OF THE ONE BELOW IT (16.0.5.4).
  //
  // It described the numbers as "scoped by CHANNEL, not by assistant key",
  // which stopped being true when 15.1.5 rescoped them to the agent — and the
  // block twelve lines down said so, so the file carried both claims at once
  // about the same query. Two descriptions of one thing eventually disagree;
  // here they already had, and the stale one read as the current design.
  //
  // Kept, because the history in it is the useful part: the first version
  // mapped anything non-Lark to "web_ui", which matches nothing, so every web
  // question was silently dropped and this page reported $0.00 against 33
  // questions while the Overview showed $1.93. Caught by reading the rendered
  // page and noticing the two disagreed, not by anything failing.
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  // `since30` is declared with the answer-quality queries above, which need it
  // earlier. One binding rather than two identical ones: two windows that are
  // meant to be the same and are computed twice is how they eventually differ.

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
  const [{ data: convos }, { data: traces }, { data: unattributed }, { data: unattributedTools }] =
    await Promise.all([
      supabase
        .from("ai_conversations")
        .select("id, model_used, cost_usd, latency_ms, rating, requested_by_employee_id, created_at")
        .eq("assistant_key", key)
        .gte("created_at", since30),
      // Was completely unscoped, so it rendered the WHOLE DEPLOYMENT's tool
      // calls as this agent's. 0092 added the column for exactly this and
      // `writeTrace` never set it — 0 of 494 rows — so it is populated from
      // that commit on.
      supabase
        .from("tool_calls")
        .select("tool_name, ok, result_rows, duration_ms")
        .eq("assistant_key", key)
        .gte("created_at", since30),
      // Rows in the window carrying NO agent at all: everything written before
      // 0092. Counted so the page can say how much it is not showing. Hiding
      // 482 rows silently is a different wrong number from showing 64 —
      // "unattributable" is not "zero", the same rule that stops unrated
      // feedback being folded into neutral.
      supabase
        .from("ai_conversations")
        .select("id")
        .is("assistant_key", null)
        .gte("created_at", since30),
      // The same honesty for the TOOL panel, which did not have it (16.0.5.4).
      // Measured 2026-08-24: 513 tool calls, 18 carrying an agent — so the
      // panel beside this was quietly reporting on 18 while the conversations
      // block above explained its own gap. One table's caveat is not the
      // other's.
      supabase
        .from("tool_calls")
        .select("id")
        .is("assistant_key", null)
        .gte("created_at", since30),
    ]);

  const unattributedCount = (unattributed ?? []).length;
  const unattributedTraceCount = (unattributedTools ?? []).length;

  const week = (convos ?? []).filter((c) => c.created_at >= since7);
  const weekCost = week.reduce((n, c) => n + Number(c.cost_usd ?? 0), 0);
  const latencies = week.map((c) => c.latency_ms).filter((n): n is number => n != null).sort((a, b) => a - b);
  const medianLatency = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  const byModel = new Map<string, number>();
  for (const c of convos ?? []) byModel.set(c.model_used, (byModel.get(c.model_used) ?? 0) + 1);
  const unhappy = (convos ?? []).filter((c) => c.rating === -1).length;
  const helpful = (convos ?? []).filter((c) => c.rating === 1).length;
  // 2.4.6.5 — the DENOMINATORS, which the pair above does not carry. A stat
  // reading "2 / 0" is true and useless: it cannot distinguish an agent people
  // are happy with from one nobody has ever rated. 0051's rule, in its own
  // words: unrated is never folded into neutral, and the figure that matters
  // is how many were rated at all.
  const answered30 = (convos ?? []).length;
  const ratedCount = (convos ?? []).filter((c) => c.rating != null).length;

  const toolStats = new Map<string, { calls: number; empty: number; errors: number }>();
  for (const t of traces ?? []) {
    let s = toolStats.get(t.tool_name);
    if (!s) toolStats.set(t.tool_name, (s = { calls: 0, empty: 0, errors: 0 }));
    s.calls++;
    if (!t.ok) s.errors++;
    else if (t.result_rows === 0) s.empty++;
  }

  // Which prompt is live, was it ever tested, and does that verdict still
  // describe anything? The single most useful thing to know about an assistant
  // whose prompt is editable — and until 0103 the last third of that question
  // could not be asked.
  //
  // `system_prompt` and `eval_prompt_digest` are selected because the verdict
  // is not readable without them: the first says whether this version is a
  // snapshot or a POINTER to the built-in constant, and the second says which
  // text the suite actually scored. Errors are destructured and logged rather
  // than discarded — PostgREST fails the WHOLE select on a column it does not
  // recognise, so a deploy that lands before migration 0103 renders this
  // banner as absent rather than as broken, and absent reads as fine.
  const liveVersionQuery = assistant.live_prompt_version_id
    ? await supabase
        .from("assistant_prompt_versions")
        .select("eval_status, eval_score, eval_total, eval_ran_at, changed_at, system_prompt, eval_prompt_digest")
        .eq("id", assistant.live_prompt_version_id)
        .maybeSingle()
    : { data: null, error: null };
  if (liveVersionQuery.error) {
    console.error("[assistant page] could not read the live prompt version", liveVersionQuery.error);
  }
  const livePrompt = liveVersionQuery.data;

  const { data: versions, error: versionsError } = await supabase
    .from("assistant_prompt_versions")
    .select(
      "id, changed_at, changed_by, system_prompt, introduction, eval_status, eval_score, eval_total, eval_ran_at, eval_prompt_digest"
    )
    .eq("assistant_key", key)
    .order("changed_at", { ascending: false })
    .limit(20);
  if (versionsError) console.error("[assistant page] could not read prompt versions", versionsError);

  // THE COMPARISON 0103's COLUMN EXISTS FOR (§13).
  //
  // Recomputes the digest of what each version resolves to RIGHT NOW and holds
  // it against the digest recorded when the suite ran. A version whose
  // `system_prompt` is NULL resolves to the built-in constant, so its effective
  // text moves every time `reasoner.ts` is edited while its stored row does not
  // change at all — which is how `8135afff` came to carry a green 9/9 for a
  // prompt that has since changed eight times.
  //
  // Resolved through `promptVersionVerdict`, the same function the CLI reads,
  // so `npm run prompts` and this screen cannot disagree about a row.
  const livePromptVerdict = livePrompt ? promptVersionVerdict(livePrompt) : null;
  const versionVerdicts = (versions ?? []).map((v) => ({ v, verdict: promptVersionVerdict(v) }));
  const staleVerdicts = versionVerdicts.filter((x) => x.verdict.verdict === "stale");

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
        crumbs={[
          { label: "Agents", href: "/admin/assistants" },
          { label: assistant.name },
        ]}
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
        {/* 2.4.6.2 — refusals through this agent's doors. Counted on CHANNEL
            because that is what access_refusals records, and the note says so
            rather than letting the figure read as more precisely per-agent
            than the data supports. */}
        <Stat
          value={refusalCount ?? 0}
          label="refusals, 30 days"
          tone={(refusalCount ?? 0) > 0 ? "warning" : "neutral"}
          note={
            doorKinds.length
              ? `people turned away at ${doorKinds.join(", ")}`
              : "no doors registered"
          }
        />
        <Stat
          value={`${weekCost.toFixed(2)}`}
          label="this week"
          note={week.length ? `$${(weekCost / week.length).toFixed(3)} an answer` : undefined}
        />
        <Stat
          value={medianLatency != null ? `${(medianLatency / 1000).toFixed(1)}s` : "—"}
          label="median answer time"
        />
        {/* 2.4.6.5. The VALUE is how many were RATED, and the split is the
            note — deliberately that way round. This stat used to read
            "2 / 0", which is true and cannot tell an agent people are happy
            with from one nobody has ever rated. Silence is not approval. */}
        <Stat
          value={ratedCount}
          label="rated, 30 days"
          tone={unhappy > helpful ? "danger" : "neutral"}
          note={
            ratedCount === 0
              ? `none of ${answered30} answers were rated`
              : `${helpful} helpful, ${unhappy} not, of ${answered30} answers`
          }
        />
        {/* The signal that needs nobody to press anything: a client search that
            found no client. Counted on `result_rows = 0`, so a tool that
            ERRORED is not swept in with one that returned nothing — different
            problems, and that column exists to keep them apart. */}
        <Stat
          value={deadEnds ?? 0}
          label="dead ends, 30 days"
          tone={(deadEnds ?? 0) > 0 ? "warning" : "neutral"}
          note="searches that found no client — see Platform › Answer quality"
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
          a bad edit does not throw, the answers just quietly get worse.

          FOUR STATES NOW, NOT THREE (16.0.5.5). "Stale" is its own state and
          not a re-labelled "untested": untested means the suite never ran,
          stale means it ran and cannot be tied to the text that would run
          today. Both need a re-run, but only one of them is a verdict somebody
          might otherwise act on.

          A STALE PASS LOSES ITS GREEN. A STALE FAILURE KEEPS ITS RED. Softening
          a red badge to amber because the prompt moved would read as an
          improvement nobody earned — the recorded failure is still the last
          thing anyone measured. So staleness changes the tone in one direction
          only, and changes the WORDS in both. */}
      {livePrompt && livePromptVerdict && (
        <div
          className={cn(
            "mt-4 flex max-w-4xl items-start gap-2 rounded-lg border px-3 py-2 text-[13px]",
            livePromptVerdict.verdict === "passed"
              ? "border-success/30 bg-success-muted"
              : livePromptVerdict.recorded === "failed"
                ? "border-danger/30 bg-danger-muted"
                : "border-warning/40 bg-warning-muted"
          )}
        >
          {livePromptVerdict.verdict === "passed" ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
          ) : (
            <AlertTriangle
              className={cn(
                "mt-0.5 size-4 shrink-0",
                livePromptVerdict.recorded === "failed" ? "text-danger" : "text-warning-foreground"
              )}
            />
          )}
          <span>
            <strong>The live prompt</strong>{" "}
            {livePromptVerdict.verdict === "passed" &&
              `passed ${livePrompt.eval_score}/${livePrompt.eval_total} on ${whenDate(livePrompt.eval_ran_at)}, against the prompt that is still in force.`}
            {livePromptVerdict.verdict === "failed" &&
              `failed ${livePrompt.eval_score}/${livePrompt.eval_total} and is answering questions right now.`}
            {livePromptVerdict.verdict === "untested" &&
              "has never been tested, and is answering questions right now."}
            {livePromptVerdict.verdict === "stale" && (
              <>
                was recorded as <strong>{livePromptVerdict.recorded}</strong> {livePrompt.eval_score}/
                {livePrompt.eval_total} on {whenDate(livePrompt.eval_ran_at)}, and{" "}
                <strong>that verdict no longer describes the prompt in force</strong>.{" "}
                {livePromptVerdict.staleReason === "no-digest"
                  ? "The run predates prompt digests (migration 0103), so nothing recorded which text it scored."
                  : `It scored a prompt digesting to ${shortDigest(livePromptVerdict.recordedDigest)}; what is live now digests to ${shortDigest(livePromptVerdict.effectiveDigest)}.`}
                {livePrompt.system_prompt === null &&
                  " This version is a pointer to the built-in prompt in the code rather than a snapshot of it, so its text moves whenever the built-in does."}{" "}
                Re-run the suite to get a verdict that can be checked.
              </>
            )}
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
          {/* Rendered, not merely computed — the panel above it counts only
              calls stamped with this agent, and 495 of 513 were written before
              `writeTrace` learned to stamp them. Saying so is the difference
              between a small number and a small number that reads as the
              whole story. */}
          {unattributedTraceCount > 0 && (
            <div className="mt-1.5 border-t pt-1.5 text-[11px] leading-relaxed">
              <b>{unattributedTraceCount}</b> further call
              {unattributedTraceCount === 1 ? "" : "s"} in this window carr
              {unattributedTraceCount === 1 ? "ies" : "y"} no agent and are not counted here. They
              predate per-agent attribution on traces, so they belong to no agent rather than to
              zero.
            </div>
          )}
        </div>
      </div>

      {/* ---- Channels: the doors, and who stands behind each ----

          A CHANNEL IS A DOOR, NOT AN AGENT (16.0.5.4). Rupash: "Channel is the
          door that user/staff will be using and may call the agents (multiple
          agents) based on the tasks."

          This header used to read "One assistant, reached two ways" and there
          have been THREE doors since 0099 added `mira-api` — a sentence that
          counted, and was wrong, on a screen listing the rows that disprove
          it. The count is now read off the rows.

          The last column used to be a two-branch ternary, lark-or-else, so the
          api door was labelled "Web sign-in, same roles and capabilities."
          Same defect in a different shape: a door described as a door it is
          not. Every kind now answers for itself, and an unrecognised kind says
          it is unrecognised rather than borrowing the web door's sentence. */}
      <SectionHeader
        title="Channels"
        description={`${(channels ?? []).length} door${(channels ?? []).length === 1 ? "" : "s"} onto ${assistant.name}, sharing this page’s prompt, tools and permissions — a person’s access does not change with the door they came in by. The door is not the agent: today each one opens onto this agent alone, and the “agent behind it” column is where that stops being true.`}
      />
      <TableWrap className="max-w-3xl">
        <Table>
          <TBody>
            {(channels ?? []).map((c) => {
              // The map is built from this same list so a miss cannot happen,
              // and it falls to `null` — "could not tell" — rather than to
              // `[]`. If that ever stops being true, the screen says it does
              // not know instead of asserting nobody is behind the door.
              const behind = agentsByDoor.get(c.key) ?? null;
              return (
              <TR key={c.key}>
                <TD className="font-medium">{c.name}</TD>
                <TD className="text-muted-foreground">{c.kind}</TD>
                <TD>
                  <Badge tone={c.status === "active" ? "success" : "danger"}>{c.status}</Badge>
                </TD>
                <TD className="text-xs text-muted-foreground">
                  {/* null is "could not read", [] is "nothing behind this
                      door". Rendered apart, because an unreachable lookup
                      showing as "no agents" is the same lie as an erroring
                      tool looking like an empty one. */}
                  {behind === null ? (
                    <span className="text-warning-foreground">could not read the agents</span>
                  ) : behind.length === 0 ? (
                    <Badge tone="warning">no agent behind this door</Badge>
                  ) : (
                    behind.map((a) => a.name).join(", ")
                  )}
                </TD>
                <TD className="text-xs text-muted-foreground">
                  {c.kind === "lark"
                    ? `${
                        dmPolicy.mode === "allowlist"
                          ? `Direct messages restricted to ${dmPolicy.allowed.length} person${dmPolicy.allowed.length === 1 ? "" : "s"}`
                          : "Direct messages are OPEN to the whole tenant"
                      }; groups need approval below.`
                    : c.kind === "web"
                      ? "Web sign-in, same roles and capabilities."
                      : c.kind === "api"
                        ? "Machine callers with a service token: evals, scripts and the scheduled jobs. A person still has to be named for the whitelist to have anything to check."
                        : `Unrecognised kind “${c.kind}” — no description, rather than another door’s.`}
                </TD>
                {/* 2.4.3.2. `channels.status` has been ENFORCED since 16.0.5 —
                    resolveChannel refuses a paused door with `channel_paused` —
                    and until now there was no way to set it from here, so the
                    only way to pause Lark was an UPDATE against the database. */}
                <TD>
                  <ChannelToggle
                    assistantKey={key}
                    channelKey={c.key}
                    channelName={c.name}
                    kind={c.kind}
                    status={c.status}
                  />
                </TD>
              </TR>
              );
            })}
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

      {/* ---- Escalation routes (2.10.4.5) ---- */}
      <SectionHeader
        title="Who to escalate to"
        description={
          <>
            The names {assistant.name} gives when she cannot answer — the only data in this console
            that gets said out loud to a colleague. Migration 0054 made this a table rather than a
            prompt constant precisely so a person changing roles would not need a deploy; until now
            it needed one anyway, because nothing could edit it.
          </>
        }
      />
      <EscalationTable
        assistantKey={key}
        assistantName={assistant.name}
        routes={escalationRoutes ?? []}
        people={(activePeople ?? []) as Array<{ id: string; full_name: string }>}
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
                {/* 2.4.5.5 — rows on file from this source. `null` means "not
                    counted here" and renders as an em dash, never as 0: a
                    source nobody counts and a source that delivered nothing
                    are different facts, and only the second is a problem. */}
                <TD className="text-xs tabular-nums text-muted-foreground">
                  {sourceCounts.get(s.connection_key) != null
                    ? `${sourceCounts.get(s.connection_key)!.toLocaleString()} rows`
                    : "—"}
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

      {/* 2.4.5.4 — under the table rather than a column inside it. Unlinking is
          not a per-row property like a status badge; it is an action on the
          SET, and the last-one guard only makes sense where the whole set is
          visible. */}
      <SourceLinks
        assistantKey={key}
        assistantName={assistant.name}
        linked={(sources ?? []).map((s) => {
          const c = s.connections as unknown as { name?: string } | null;
          return { key: s.connection_key, name: c?.name ?? s.connection_key };
        })}
        available={(allConnections ?? []) as Array<{ key: string; name: string }>}
      />

      {/* ---- Verdicts that no longer describe a prompt (16.0.5.5) ----

          Rendered rather than merely computed. The digest column would be
          §13's own defect if the only thing consuming it were an if-statement.

          An ALERT, not a second history table: it appears only when at least
          one recorded verdict cannot be tied to the text it claims to have
          tested, which is the actionable state. When every verdict checks out,
          this is silent and the history below says everything there is to say.

          The one that matters is not the live version — it is a version
          somebody might REVERT to. The console offers "put back the version
          that passed" in one click, and for a version whose `system_prompt` is
          NULL that click changes no text at all: it repoints
          `live_prompt_version_id` at a row carrying a green badge earned by a
          prompt that has since moved. */}
      {staleVerdicts.length > 0 && (
        <Callout tone="warning" className="mt-8 max-w-4xl">
          <p>
            <strong>
              {staleVerdicts.length} recorded verdict{staleVerdicts.length === 1 ? "" : "s"} below
              cannot be tied to the prompt {staleVerdicts.length === 1 ? "it" : "they"} claim
              {staleVerdicts.length === 1 ? "s" : ""} to have tested.
            </strong>{" "}
            A version with no stored text is a pointer to the built-in prompt in the code, so its
            content moves every time that constant is edited while the row itself does not change.
            Treat these as untested: reverting to one applies today&apos;s prompt, not the one that
            was scored.
          </p>
          <ul className="mt-1.5 space-y-1">
            {staleVerdicts.map(({ v, verdict }) => (
              <li key={v.id}>
                <code className="text-xs">{v.id.slice(0, 8)}</code> · saved {whenDate(v.changed_at)}{" "}
                · recorded <strong>{verdict.recorded}</strong> {v.eval_score}/{v.eval_total} on{" "}
                {whenDate(v.eval_ran_at)} —{" "}
                {verdict.staleReason === "no-digest"
                  ? "the run predates prompt digests (migration 0103), so nothing recorded which text it scored"
                  : `scored ${shortDigest(verdict.recordedDigest)}, now resolves to ${shortDigest(verdict.effectiveDigest)}`}
              </li>
            ))}
          </ul>
        </Callout>
      )}

      {/* ---- Identity (2.4.1.1): who this agent IS, as distinct from what it
           says (ConfigEditor) and which model answers (AgentSettings). */}
      <div className="mt-8 max-w-3xl">
        <IdentitySettings
          assistantKey={key}
          name={assistant.name}
          description={assistant.description}
          status={assistant.status}
        />
      </div>

      {/* ---- Model & routing settings (16.F.18) ---- */}
      <div className="mt-8 max-w-3xl">
        <AgentSettings
          assistantKey={key}
          assistantName={assistant.name}
          departmentName={department?.name ?? assistant.department_key}
          preferredTier={assistant.preferred_tier}
          fallbackTier={assistant.fallback_tier}
          taskCeilingTier={assistant.task_ceiling_tier}
          reasonerKey={assistant.reasoner_key}
          reasonerOptions={registeredReasonerKeys()}
        />
      </div>

      {/* ---- Prompt, introduction, tools, DM policy ---- */}
      <ConfigEditor
        assistantKey={key}
        assistantName={assistant.name}
        systemPrompt={config.systemPrompt}
        introduction={config.introduction}
        promptSource={config.promptSource}
        introductionSource={config.introductionSource}
        tools={tools ?? []}
        permissions={(allPermissions ?? []) as Array<{ key: string; description: string | null }>}
        versions={(versions ?? []).map((v, i) => ({
          id: v.id,
          changed_at: v.changed_at,
          changed_by_name: versionAuthors[v.changed_by ?? ""] ?? null,
          system_prompt: v.system_prompt,
          introduction: v.introduction,
          // The COMPUTED verdict, not the stored one. This passed
          // `v.eval_status` straight through, so the row still said "passed"
          // for a version whose prompt has moved — and the revert button, which
          // picks the newest passing version, would still have offered it. The
          // stale badge and the exclusion in `lastGood` are both downstream of
          // this line: a widened type that nothing feeds is a badge that never
          // renders.
          eval_status: versionVerdicts[i].verdict.verdict,
          recorded: v.eval_status,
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

      {/* 2.4.1.5 — what actually changed between two saved prompts. Placed
          under the versions list because that list is where somebody notices
          two versions worth comparing. */}
      <div className="mt-8 max-w-3xl">
        <VersionDiff
          versions={(versions ?? []).map((v) => ({
            id: v.id,
            changed_at: v.changed_at,
            system_prompt: v.system_prompt,
            label: `${whenDate(v.changed_at)}${
              versionAuthors[v.changed_by as string] ? ` · ${versionAuthors[v.changed_by as string]}` : ""
            }${v.id === assistant.live_prompt_version_id ? " · live" : ""}`,
          }))}
        />
      </div>

      {/* ---- Who may address this agent ----
          This was a read-only line pointing at /admin/roles, which has no
          control either — the two screens pointed at each other while
          `toggle_role` sat unused in the API. See role-access.tsx. */}
      <SectionHeader
        title="Which roles may ask"
        description={`Reach is the second of two gates: a person also needs the capability their question touches. Granting a role here does not widen what it can see — only which agent it may address. A new role reaches nothing until it is granted (migration 0109).`}
      />
      <RoleAccess
        assistantKey={key}
        assistantName={assistant.name}
        roles={(allRoles ?? []).map((r) => ({
          key: r.key,
          name: r.name,
          is_system: Boolean(r.is_system),
          granted: grantedRoleKeys.has(r.key),
          capabilityCount: capsByRole.get(r.key) ?? 0,
          people: peopleByRole.get(r.key) ?? 0,
        }))}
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
