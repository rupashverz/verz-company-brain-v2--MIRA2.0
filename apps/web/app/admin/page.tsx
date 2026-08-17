import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";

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
    { data: siteChecks },
    { data: models },
    { count: blockedChats },
  ] = await Promise.all([
    supabase
      .from("ai_conversations")
      .select("id, requested_by_employee_id, channel, cost_usd, rating, created_at, model_used, input_tokens")
      .gte("created_at", since7),
    // The week before, so "is it growing" is a comparison rather than a feeling.
    supabase
      .from("ai_conversations")
      .select("id, requested_by_employee_id, channel")
      .gte("created_at", since14)
      .lt("created_at", since7),
    supabase.from("employees").select("id, active, role_key, is_super_admin"),
    supabase.from("connections").select("key, name, status, last_run_at, last_run_status, schedule"),
    supabase.from("tool_calls").select("tool_name, ok, result_rows").gte("created_at", since30),
    supabase.from("knowledge_documents").select("id, updated_at"),
    supabase.from("site_checks").select("verdict").neq("verdict", "up").limit(2000),
    // `status`, not `active` — the first version of this asked for a column
    // that does not exist, and PostgREST answered with nothing rather than an
    // error. The card would have reported zero unpriced models forever while
    // looking like it had checked. Same silent-wrong shape as the 1000-row
    // `.select()` cap this project has been bitten by twice.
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
  const everything = recent ?? [];
  const asked = everything.filter((c) => c.channel !== "api");
  const machine = everything.length - asked.length;
  const askers = new Set(asked.map((c) => c.requested_by_employee_id).filter(Boolean));
  const previousHuman = (previous ?? []).filter((c) => c.channel !== "api");
  const prevAskers = new Set(previousHuman.map((c) => c.requested_by_employee_id).filter(Boolean));
  const activeStaff = (people ?? []).filter((p) => p.active).length;
  const weekOnWeek = previousHuman.length
    ? Math.round(((asked.length - previousHuman.length) / previousHuman.length) * 100)
    : null;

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

  // "Unpriced" splits into two very different things, and reporting them
  // together would raise an alarm about something already fixed.
  //
  // An answer with TOKENS but no price is a real gap — a model nobody has
  // priced, and the spend total is genuinely short by that much. An answer with
  // NO tokens at all predates the usage accounting (wired 2026-08-15) or came
  // from the static introduction, which costs nothing because no model ran.
  // Only the first is worth anyone's attention.
  const unpricedWithTokens = everything.filter((c) => c.cost_usd == null && c.input_tokens != null).length;
  const preInstrumentation = everything.filter((c) => c.cost_usd == null && c.input_tokens == null).length;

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

  const staleDocs = (knowledge ?? []).filter(
    (d) => (Date.now() - new Date(d.updated_at).getTime()) / 86_400_000 > 365
  ).length;
  if (staleDocs) {
    attention.push({
      text: `${staleDocs} knowledge document${staleDocs === 1 ? "" : "s"} untouched for over a year — a stale SOP is a wrong answer waiting to be retrieved`,
      href: "/admin/knowledge",
      severity: "medium",
    });
  }

  const brokenSites = (siteChecks ?? []).length;

  const card: React.CSSProperties = {
    border: "1px solid #eee",
    borderRadius: 8,
    padding: "16px 18px",
    minWidth: 200,
    flex: "1 1 200px",
  };
  const big: React.CSSProperties = { fontSize: 28, fontWeight: 600, lineHeight: 1.1 };
  const label: React.CSSProperties = { fontSize: 12, color: "#888", marginTop: 4 };
  const statLabelMuted: React.CSSProperties = { fontSize: 11, color: "#999", marginTop: 4, lineHeight: 1.5 };
  const h2: React.CSSProperties = { fontSize: 15, marginTop: 34, marginBottom: 10 };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Overview</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 720, lineHeight: 1.6 }}>
        The last seven days. Everything here is measured from what actually happened, not
        configured — if a number looks wrong, the thing it measures is wrong.
      </p>

      {/* ---- 1. Is anyone using it? ---- */}
      <h2 style={h2}>Is it being used?</h2>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div style={card}>
          <div style={big}>{asked.length}</div>
          <div style={label}>
            questions from PEOPLE this week
            {weekOnWeek != null && (
              <span style={{ color: weekOnWeek >= 0 ? "#0a7" : "#c60" }}>
                {" "}
                {weekOnWeek >= 0 ? "+" : ""}
                {weekOnWeek}% on last week
              </span>
            )}
          </div>
        </div>
        <div style={card}>
          <div style={big}>
            {askers.size}
            <span style={{ fontSize: 15, color: "#aaa", fontWeight: 400 }}> / {activeStaff}</span>
          </div>
          <div style={label}>
            people asked{prevAskers.size ? ` (was ${prevAskers.size})` : ""}. A Brain nobody asks is
            a failed project however good the schema is.
          </div>
        </div>
        {machine > 0 && (
          <div style={card}>
            <div style={{ ...big, color: "#888" }}>{machine}</div>
            <div style={statLabelMuted}>
              machine calls — the eval suite and scripted checks, on the <code>api</code> channel.
              Counted separately because folding them into the figure above would have reported
              roughly eight times the real usage, in the flattering direction.
            </div>
          </div>
        )}
        <div style={card}>
          <div style={big}>
            {new Set(asked.map((c) => c.channel)).size}
          </div>
          <div style={label}>
            channels in use — {[...new Set(asked.map((c) => c.channel))].join(", ") || "none yet"}
          </div>
        </div>
      </div>

      {/* ---- 2. Are the answers good? ---- */}
      <h2 style={h2}>Are the answers any good?</h2>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div style={card}>
          <div style={big}>
            {rated.length}
            <span style={{ fontSize: 15, color: "#aaa", fontWeight: 400 }}> / {asked.length}</span>
          </div>
          <div style={label}>
            answers rated. <strong>Unrated is not approval</strong> — most answers are never rated,
            so this figure is about coverage, not satisfaction.
          </div>
        </div>
        <div style={{ ...card, borderColor: unhappy ? "#f0cfcf" : "#eee" }}>
          <div style={{ ...big, color: unhappy ? "#b00" : "#111" }}>{unhappy}</div>
          <div style={label}>marked unhelpful</div>
        </div>
        <div style={{ ...card, borderColor: deadEnds ? "#eadfc0" : "#eee" }}>
          <div style={{ ...big, color: deadEnds ? "#c60" : "#111" }}>{deadEnds}</div>
          <div style={label}>
            searches that found no client, of {searches.length} (30 days). Each is a question MIRA
            could not ground — and it needs nobody to report it.
          </div>
        </div>
        <div style={{ ...card, borderColor: toolErrors ? "#f0cfcf" : "#eee" }}>
          <div style={{ ...big, color: toolErrors ? "#b00" : "#111" }}>{toolErrors}</div>
          <div style={label}>tool errors (30 days)</div>
        </div>
      </div>
      <p style={{ fontSize: 12, color: "#888", marginTop: 8 }}>
        <Link href="/admin/platform/quality">Answer quality</Link> has the questions themselves.
      </p>

      {/* ---- 3. What is it costing? ---- */}
      <h2 style={h2}>What is it costing?</h2>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div style={card}>
          <div style={big}>${weekCost.toFixed(2)}</div>
          <div style={label}>this week, priced at the rates in force when each answer ran</div>
        </div>
        <div style={card}>
          <div style={big}>${perAnswer.toFixed(3)}</div>
          <div style={label}>per answer on average</div>
        </div>
        <div style={card}>
          <div style={big}>${(perAnswer * asked.length * 52).toFixed(0)}</div>
          <div style={label}>
            a year at this rate — an extrapolation from one week, not a forecast
          </div>
        </div>
        {unpricedWithTokens > 0 && (
          <div style={{ ...card, borderColor: "#eadfc0" }}>
            <div style={{ ...big, color: "#c60" }}>{unpricedWithTokens}</div>
            <div style={label}>
              answers that used a model with no price set, so the totals above are an{" "}
              <strong>under</strong>count
            </div>
          </div>
        )}
      </div>

      {preInstrumentation > 0 && (
        <p style={{ fontSize: 12, color: "#888", marginTop: 8, maxWidth: 760 }}>
          A further {preInstrumentation} answers this week carry no token count at all — they either
          predate the usage accounting (wired 2026-08-15) or were the static introduction, which runs
          no model and costs nothing. Not a pricing gap, and separated from the figure above so it
          does not read like one.
        </p>
      )}

      {/* ---- 4. What needs attention ---- */}
      <h2 style={h2}>Needs attention</h2>
      {attention.length === 0 ? (
        <p style={{ fontSize: 13, color: "#0a7" }}>
          Nothing. Every sync ran, every active model is priced, no answer was marked unhelpful, and
          no group is waiting on approval.
        </p>
      ) : (
        <ul style={{ fontSize: 13, lineHeight: 1.9, paddingLeft: 18, maxWidth: 760 }}>
          {attention
            .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1))
            .map((a, i) => (
              <li key={i} style={{ color: a.severity === "high" ? "#b00" : "#c60" }}>
                {a.text} · <Link href={a.href}>look</Link>
              </li>
            ))}
        </ul>
      )}

      {brokenSites > 0 && (
        <p style={{ fontSize: 12, color: "#888", marginTop: 14, maxWidth: 760, lineHeight: 1.7 }}>
          Separately, <strong>{brokenSites} client domains</strong> are not healthy — no DNS, no
          response, or a bad certificate. That is client infrastructure rather than something wrong
          with the Brain, so it is not in the list above; MIRA now volunteers it when anyone asks
          about one of those clients. <Link href="/admin/platform">Platform</Link> has the detail.
        </p>
      )}
    </>
  );
}
