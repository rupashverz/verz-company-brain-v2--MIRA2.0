import Link from "next/link";
import { CheckCircle2, ArrowUpRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { DailyBars } from "@/components/admin/daily-bars";
import { money, count } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * The Overview — what an administrator actually wants to know.
 *
 * Rupash, 2026-08-16: "In backend should have make sense information that any
 * ADMIN would like to see."
 *
 * It used to be six row counts. A row count is not information: knowing there
 * are 126 employees and 9 roles tells you nothing you would act on, and it is
 * the same number tomorrow whether the system is working perfectly or has been
 * silently broken for a week.
 *
 * So this answers four questions instead, in the order they matter:
 *
 *   1. Is anyone using it?      — a Brain nobody asks is a failed project
 *                                 however good the schema is
 *   2. Are the answers good?    — everything else can look perfect while every
 *                                 answer is wrong
 *   3. What is it costing?      — measured, never estimated
 *   4. What needs attention?    — the only section that should ever be empty
 *
 * NEEDS ATTENTION IS LAST AND SHOULD USUALLY BE SHORT. A dashboard where
 * everything is a warning is a dashboard where nothing is. Each entry here is
 * something a person can actually do something about today; anything that is
 * merely true but not actionable belongs on its own screen.
 */
export default async function AdminOverview() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString();

  const [
    { data: recent },
    { data: previous },
    { data: people },
    { data: connections },
    { data: toolCalls },
    { data: knowledge },
    { count: unhealthySites },
    { data: models },
    { count: blockedChats },
  ] = await Promise.all([
    supabase
      .from("ai_conversations")
      .select("id, requested_by_employee_id, channel, channel_key, source, cost_usd, rating, created_at, model_used, input_tokens")
      .gte("created_at", since7),
    // The week before, so "is it growing" is a comparison rather than a feeling.
    // `created_at` is selected here as well as in the block above because the
    // chart plots fourteen days, not seven.
    supabase
      .from("ai_conversations")
      .select("id, requested_by_employee_id, channel, source, created_at")
      .gte("created_at", since14)
      .lt("created_at", since7),
    supabase.from("employees").select("id, active, role_key, is_super_admin"),
    supabase.from("connections").select("key, name, status, last_run_at, last_run_status, schedule"),
    supabase.from("tool_calls").select("tool_name, ok, result_rows").gte("created_at", since30),
    // Live documents only: a deleted one cannot be a stale SOP waiting to be
    // retrieved, because nothing can retrieve it (0062).
    supabase.from("knowledge_documents").select("id, updated_at").is("deleted_at", null),
    // COUNTED IN THE DATABASE, not by measuring the length of a capped read.
    // This was `.select("verdict").neq(...).limit(2000)` followed by
    // `.length`, which is correct at today's 564 and silently becomes "2000"
    // later — the same family as the 1000-row `.select()` cap that has cost
    // this project real data twice (§2.10.3.2).
    //
    // `verdict` WAS THAT ORIGINAL QUERY'S COLUMN, AND IT IS DEAD. It was only
    // ever written by the old 2,179-domain sweep (check-live-vs-records.mjs),
    // whose rows migration 0069 deleted when site health moved to the
    // watchlist (2026-08-18). The new checker (check-watchlist.mjs) never
    // sets `verdict` at all, so this read `0` regardless of real findings —
    // confirmed live: it stayed 0 even with a genuine unacknowledged finding
    // on record. Real per-site results live in `finding` ('ok' or a reason
    // like `no_mx`/`cert_expired`/`form_broken`), which both the nightly
    // watchlist run and a manual check-now write.
    supabase
      .from("site_checks")
      .select("*", { count: "exact", head: true })
      .not("finding", "is", null)
      .neq("finding", "ok")
      .is("acknowledged_at", null),
    // `status`, not `active` — the first version of this asked for a column
    // that does not exist, and PostgREST answered with nothing rather than an
    // error. The card would have reported zero unpriced models forever while
    // looking like it had checked.
    supabase.from("models").select("key, input_cost_per_mtok, status"),
    supabase.from("assistant_chats").select("chat_id", { count: "exact", head: true }).neq("status", "approved"),
  ]);

  // ---- 1. Adoption -------------------------------------------------------
  //
  // MACHINE TRAFFIC IS SEPARATED FROM PEOPLE, and this correction matters more
  // than it looks. Of 289 questions in the first week this dashboard measured,
  // 252 arrived on the `api` channel — eval suite runs and my own verification
  // calls, not anybody using MIRA. Counting those as adoption would have made
  // the headline number roughly eight times the truth, in the flattering
  // direction, on the one figure the programme plan says decides whether this
  // project succeeded.
  //
  // A dashboard that overstates its own success is worse than no dashboard.
  // 15.1.7: filtered on what the turn WAS, not which door it used.
  //
  // This was `channel !== "api"`, a proxy that came apart in both directions —
  // a future integration serving real staff over the API would be counted as a
  // machine, and an eval pointed at the web channel would be counted as a
  // person, in the flattering direction, on the one figure the programme plan
  // says decides whether this project succeeded.
  //
  // Rows before migration 0098 were backfilled from exactly that proxy, so
  // these numbers do not move on the day it lands. What changes is that every
  // row from now on states its own answer.
  const everything = recent ?? [];
  const asked = everything.filter((c) => c.source === "human");
  const machine = everything.length - asked.length;
  const askers = new Set(asked.map((c) => c.requested_by_employee_id).filter(Boolean));
  const previousHuman = (previous ?? []).filter((c) => c.source === "human");
  const prevAskers = new Set(previousHuman.map((c) => c.requested_by_employee_id).filter(Boolean));
  const activeStaff = (people ?? []).filter((p) => p.active).length;
  const weekOnWeek = previousHuman.length
    ? Math.round(((asked.length - previousHuman.length) / previousHuman.length) * 100)
    : null;

  // ---- The 14-day shape --------------------------------------------------
  //
  // BUCKETED BY SINGAPORE DATE, not by UTC. Supabase's session is UTC, and
  // between Singapore midnight and 08:00 that puts a question on the previous
  // day — the same one-day error that migration 0025 exists to fix in the
  // expiry views, and it would show here as a chart whose last bar is always
  // suspiciously short in the morning.
  const sgtDay = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const perDay = new Map<string, number>();
  for (const c of [...previousHuman, ...asked]) {
    if (!c.created_at) continue;
    const key = sgtDay(c.created_at);
    perDay.set(key, (perDay.get(key) ?? 0) + 1);
  }
  const today = sgtDay(new Date().toISOString());
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (13 - i));
    const day = d.toISOString().slice(0, 10);
    return {
      day,
      label: d.toLocaleDateString("en-SG", { day: "numeric", month: "short", timeZone: "UTC" }),
      value: perDay.get(day) ?? 0,
    };
  });

  // ---- 2. Quality --------------------------------------------------------
  const rated = asked.filter((c) => c.rating != null);
  const unhappy = rated.filter((c) => c.rating === -1).length;
  const searches = (toolCalls ?? []).filter((t) => t.tool_name === "search_clients");
  const deadEnds = searches.filter((t) => t.ok && t.result_rows === 0).length;
  const toolErrors = (toolCalls ?? []).filter((t) => !t.ok).length;

  // ---- 3. Cost -----------------------------------------------------------
  // Priced answers only. Averaging over unpriced ones would quietly report a
  // number lower than the truth, which is the wrong direction for a cost figure
  // to be wrong in.
  const priced = everything.filter((c) => c.cost_usd != null);
  const weekCost = priced.reduce((n, c) => n + Number(c.cost_usd), 0);
  const perAnswer = priced.length ? weekCost / priced.length : 0;

  // "Unpriced" splits into THREE things, not two, and the original split got
  // the middle one wrong in a way that only showed up against live data.
  //
  // The old rule read "tokens but no cost" as "a model nobody has priced" and
  // coloured it as something to go and fix. On 2026-08-17 that tile reported 48
  // such answers, all on `kimi-k3` — a model priced at $3/$15 per Mtok since
  // before any of them ran. Nobody could have acted on it, because there was
  // nothing to set.
  //
  // What they actually are is historical. The last one is timestamped
  // 15:19:58 and the first PRICED kimi-k3 answer 15:21:51, under two minutes
  // later: a deploy boundary, not a gap. They are the token-carrying half of
  // exactly the same "predates the cost accounting" bucket the tokenless rows
  // were already in.
  //
  // So the test is now against the MODELS TABLE rather than against the row:
  // if the model that answered has no price today, the total is genuinely short
  // and somebody can fix it. If it is priced, the row simply predates the
  // arithmetic, and saying so is the difference between a dashboard that
  // reports and one that nags.
  //
  // Compared on a NORMALISED key, because the two tables spell one model
  // differently: `models.key` is `kimi-k2-6` and `ai_conversations.model_used`
  // is `kimi-k2.6`. An exact-match lookup would classify every K2.6 answer as
  // running on an unknown, unpriced model — a join that fails silently and
  // reports the failure as a finding.
  const normaliseModelKey = (k: string | null) => (k ?? "").toLowerCase().replace(/\./g, "-");
  const pricedModelKeys = new Set(
    (models ?? [])
      .filter((m) => m.input_cost_per_mtok != null)
      .map((m) => normaliseModelKey(m.key))
  );
  const noCostWithTokens = everything.filter((c) => c.cost_usd == null && c.input_tokens != null);
  const unpricedWithTokens = noCostWithTokens.filter(
    (c) => !pricedModelKeys.has(normaliseModelKey(c.model_used))
  ).length;
  const preInstrumentation =
    everything.filter((c) => c.cost_usd == null && c.input_tokens == null).length +
    (noCostWithTokens.length - unpricedWithTokens);

  // ---- 4. What needs attention -------------------------------------------
  const attention: { text: string; href: string; severity: "high" | "medium" }[] = [];

  for (const c of connections ?? []) {
    if (c.last_run_status && c.last_run_status !== "ok" && c.last_run_status !== "success") {
      attention.push({
        text: `The ${c.name} sync last finished "${c.last_run_status}"`,
        href: "/admin/platform",
        severity: "high",
      });
    } else if (c.schedule && c.schedule !== "manual" && c.last_run_at) {
      const days = (Date.now() - new Date(c.last_run_at).getTime()) / 86_400_000;
      if (days > 2) {
        attention.push({
          text: `${c.name} has not synced for ${Math.floor(days)} days, though it is scheduled`,
          href: "/admin/platform",
          severity: "high",
        });
      }
    }
  }

  const unpricedModels = (models ?? []).filter((m) => m.status === "active" && m.input_cost_per_mtok == null);
  if (unpricedModels.length) {
    attention.push({
      text: `${unpricedModels.length} active model${unpricedModels.length === 1 ? " has" : "s have"} no price set — spend is being under-reported`,
      href: "/admin/models",
      severity: "medium",
    });
  }

  if (unhappy > 0) {
    attention.push({
      text: `${unhappy} answer${unhappy === 1 ? " was" : "s were"} marked unhelpful this week`,
      href: "/admin/platform/quality",
      severity: "high",
    });
  }

  if (blockedChats) {
    attention.push({
      text: `${blockedChats} Lark group${blockedChats === 1 ? " is" : "s are"} waiting on approval — MIRA is refusing them`,
      href: "/admin/assistants/mira",
      severity: "medium",
    });
  }

  // THIS CHECK COULD NEVER FIRE, AND IT READ AS COVERAGE (corrected 2026-08-29).
  //
  // It counted documents whose `updated_at` was over a year old. But
  // `sync-lark-wiki.mjs` rewrites `updated_at` on EVERY document on EVERY run —
  // and the `set_updated_at` trigger would anyway — so for a wiki-sourced SOP
  // that column means "when we last pulled", never "when the document last
  // changed". Every one of the 16 documents comes from the wiki. The count was
  // therefore always zero, and "a stale SOP is a wrong answer waiting to be
  // retrieved" was a warning that could not be issued.
  //
  // `source_synced_at` does not fix it either: that also says when we pulled.
  // **Nothing in this system captures Lark's own edit time** — the sync stores
  // the node token as identity and no `obj_edit_time` — so "this SOP is old" is
  // not answerable from the data we hold, by any column.
  //
  // So the check is replaced rather than repaired, with the thing that IS true
  // and is arguably more useful: the wiki sync has **no schedule at all** — no
  // workflow, no cron, no npm script — so the corpus is exactly as current as
  // the last time a person ran it by hand. That is the real risk, it is
  // measurable, and until today it was invisible because the sync never even
  // recorded its runs.
  const wikiConn = (connections ?? []).find((c) => c.key === "lark_wiki");
  const wikiPulledDaysAgo = wikiConn?.last_run_at
    ? (Date.now() - new Date(wikiConn.last_run_at).getTime()) / 86_400_000
    : null;
  if (wikiPulledDaysAgo === null) {
    attention.push({
      text: `The SOP corpus has no recorded sync — sync-lark-wiki has no schedule and runs only by hand, so nothing can say how current MIRA's policy answers are`,
      href: "/admin/knowledge",
      severity: "medium",
    });
  } else if (wikiPulledDaysAgo > 2) {
    // WAS `> 30`, AND SAID THE SYNC HAD NO SCHEDULE (corrected 2026-09-03).
    // Both halves were written when the wiki sync was genuinely manual, and
    // both stopped being true when it went nightly (§3.2.6). A 30-day
    // threshold on a DAILY sync is not a warning, it is a month of silence:
    // by the time it fires the SOP corpus has been stale for four weeks and
    // MIRA has been answering policy questions from it the whole time. Two
    // days is one missed night plus slack.
    attention.push({
      text: `SOPs last pulled from Lark ${Math.round(wikiPulledDaysAgo)} days ago — this sync runs nightly at 03:00, so more than a day means it has stopped`,
      href: "/admin/knowledge",
      severity: "medium",
    });
  }

  const brokenSites = unhealthySites ?? 0;

  return (
    <>
      <PageHeader
        title="Overview"
        description="The last seven days. Everything here is measured from what actually happened, not configured — if a number looks wrong, the thing it measures is wrong."
      />

      {/* ---- 1. Is anyone using it? ---- */}
      {/* Each answer is a PANEL, not a heading over floating boxes. The old
          composition put four bare grids on the page background, which is what
          made a console converted to the design system still read as a
          document. */}
      <Panel title="Is it being used?" bodyClassName="p-3">
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Questions from people, per day</CardTitle>
            <CardDescription>
              Fourteen days, bucketed by Singapore date rather than UTC. Machine calls are excluded,
              for the reason in the tile beside this.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DailyBars data={days} />
          </CardContent>
        </Card>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
          <Stat
            value={count(asked.length)}
            label="questions from people this week"
            note={
              weekOnWeek != null ? (
                <span className={weekOnWeek >= 0 ? "text-success" : "text-warning-foreground"}>
                  {weekOnWeek >= 0 ? "+" : ""}
                  {weekOnWeek}% on last week
                </span>
              ) : undefined
            }
          />
          <Stat
            value={count(askers.size)}
            secondary={`/ ${activeStaff}`}
            label={`people asked${prevAskers.size ? ` (was ${prevAskers.size})` : ""}`}
            note="A Brain nobody asks is a failed project however good the schema is."
          />
        </div>
      </div>

      <StatRow className="mt-3">
        {machine > 0 && (
          <Stat
            value={count(machine)}
            label="machine calls, counted separately"
            note={
              <>
                The eval suite and scripted checks, on the <code>api</code> channel. Folding them in
                would have reported roughly eight times the real usage, in the flattering direction.
              </>
            }
          />
        )}
        <Stat
          value={count(new Set(asked.map((c) => c.channel_key).filter(Boolean)).size)}
          label="channels in use"
          // 16.0.5.4.6: channel_key (the resolved DOOR, e.g. "mira-api"), not
          // the legacy `channel` kind column — the latter carries dirty
          // historical spellings (a trailing-space "lark ", the old "web_ui")
          // that inflated this count to 5 distinct values for 3 real doors.
          note={[...new Set(asked.map((c) => c.channel_key).filter(Boolean))].join(", ") || "none yet"}
        />
      </StatRow>
      </Panel>

      {/* ---- 2. Are the answers good? ---- */}
      <Panel
        className="mt-4"
        title="Are the answers any good?"
        description="Everything else on this page measures the machine, and the machine can look perfect while every answer is wrong."
        actions={
          <Link
            href="/admin/platform/quality"
            className="inline-flex items-center gap-1 text-xs text-brand hover:underline"
          >
            The questions themselves <ArrowUpRight className="size-3" />
          </Link>
        }
        bodyClassName="p-3"
      >
      <StatRow>
        <Stat
          value={count(rated.length)}
          secondary={`/ ${asked.length}`}
          label="answers rated"
          note={
            <>
              <strong className="text-foreground">Unrated is not approval.</strong> Most answers are
              never rated, so this is about coverage, not satisfaction.
            </>
          }
        />
        <Stat
          value={count(unhappy)}
          label="marked unhelpful"
          tone={unhappy ? "danger" : "neutral"}
        />
        <Stat
          value={count(deadEnds)}
          secondary={`of ${searches.length}`}
          label="searches that found no client (30 days)"
          tone={deadEnds ? "warning" : "neutral"}
          note="Each is a question MIRA could not ground, and it needs nobody to report it."
        />
        <Stat
          value={count(toolErrors)}
          label="tool errors (30 days)"
          tone={toolErrors ? "danger" : "neutral"}
        />
      </StatRow>

      </Panel>

      {/* ---- 3. What is it costing? ---- */}
      <Panel className="mt-4" title="What is it costing?" bodyClassName="p-3">
      <StatRow>
        <Stat
          value={money(weekCost)}
          label="this week"
          note="Priced at the rates in force when each answer ran."
        />
        <Stat value={money(perAnswer)} label="per answer on average" />
        <Stat
          value={`$${(perAnswer * asked.length * 52).toFixed(0)}`}
          label="a year at this rate"
          note="An extrapolation from one week, not a forecast."
        />
        {unpricedWithTokens > 0 && (
          <Stat
            value={count(unpricedWithTokens)}
            label="answers on a model with no price set"
            tone="warning"
            note={
              <>
                So the totals beside this are an <strong className="text-foreground">under</strong>
                count.
              </>
            }
          />
        )}
      </StatRow>

      {preInstrumentation > 0 && (
        <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
          A further {preInstrumentation} answers this week carry no cost for a reason nobody needs to
          act on: they predate the usage accounting (wired 2026-08-15, and the boundary is visible to
          the minute in the data), or they were the static introduction, which runs no model and
          costs nothing. Not a pricing gap, and kept apart from the figure above so it cannot read
          like one.
        </p>
      )}
      </Panel>

      {/* ---- 4. What needs attention ---- */}
      <Panel
        className="mt-4"
        title="Needs attention"
        count={attention.length || undefined}
        description="Only things somebody can act on today. A dashboard where everything is a warning is a dashboard where nothing is."
        bodyClassName="p-3"
      >
      {attention.length === 0 ? (
        <EmptyState
          tone="success"
          icon={<CheckCircle2 className="size-5" />}
          title="Nothing needs attention"
          description="Every sync ran, every active model is priced, no answer was marked unhelpful, and no group is waiting on approval."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {attention
            .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1))
            .map((a, i) => (
              <li key={i}>
                <Link
                  href={a.href}
                  className={cnAttention(a.severity)}
                >
                  <span
                    aria-hidden
                    className={
                      a.severity === "high"
                        ? "mt-1.5 size-1.5 shrink-0 rounded-full bg-danger"
                        : "mt-1.5 size-1.5 shrink-0 rounded-full bg-warning"
                    }
                  />
                  <span className="min-w-0 flex-1 text-sm leading-relaxed">{a.text}</span>
                  <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
        </ul>
      )}

      {brokenSites > 0 && (
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Separately, <strong className="text-foreground">{count(brokenSites)} client domains</strong>{" "}
          are not healthy. That is client infrastructure rather than anything wrong with the Brain,
          so it is not in the list above.{" "}
          <Link href="/admin/platform/site-health" className="text-brand hover:underline">
            Site health
          </Link>{" "}
          has them.
        </p>
      )}
      </Panel>
    </>
  );
}

/** Severity decides the border, never the text colour on its own (§2.10.5.7). */
function cnAttention(severity: "high" | "medium") {
  return [
    "flex items-start gap-2.5 rounded-lg border bg-card px-3 py-2.5 transition-colors hover:bg-muted/50",
    severity === "high" ? "border-danger/30" : "border-warning/40",
  ].join(" ");
}
