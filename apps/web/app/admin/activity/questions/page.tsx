import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { SavedViews } from "@/components/admin/saved-views";
import { ExportView } from "@/components/admin/export-view";
import { collectExportIds, EXPORT_CEILING } from "@/lib/admin/export-ids";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, ListFilters, Pager } from "@/lib/admin/list-controls";
import { PageHeader } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * Every question, whichever channel it came in by. Split out of Platform
 * (§2.10.2), and the search is now done in the DATABASE (§2.10.3.1).
 *
 * THE OLD VERSION WOULD HAVE STOPPED TELLING THE TRUTH WITHOUT SAYING SO. It
 * pulled the most recent 1,000 conversations and filtered them in JavaScript,
 * which is correct at today's 414 and becomes a search box that quietly ignores
 * everything older than the last thousand — while still returning results, so
 * nothing about it looks broken. Same family as the PostgREST 1,000-row cap
 * this project has already been bitten by twice.
 *
 * `ilike` over the question text plus an exact match on channel and model. Not
 * full-text: the question column has no tsvector, and `%needle%` over a few
 * thousand rows is faster than the migration would be worth today. When it
 * stops being, the fix is an index rather than a rewrite of this page.
 */
export default async function QuestionsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 50 });
  /** Next gives a repeated query param as an array; take the first. Same shape `readListState` uses internally. */
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

  let query = supabase
    .from("ai_conversations")
    .select(
      "id, channel, question, model_used, latency_ms, created_at, requested_by_employee_id, rating, cost_usd, confidence, confidence_reasons",
      {
      count: "exact",
    })
    .order("created_at", { ascending: false });

  if (state.q) {
    // `or` takes a comma-separated filter list, and a comma inside the needle
    // would split it into two filters. Stripping them is cruder than escaping
    // and cannot produce a malformed filter, which is the failure that matters.
    const needle = state.q.replace(/[,()]/g, " ").trim();
    query = query.or(
      `question.ilike.%${needle}%,channel.ilike.%${needle}%,model_used.ilike.%${needle}%`
    );
  }

  // ── 2.11.2.4 — FILTER BY CHANNEL AND BY RATING ───────────────────────────
  //
  // The free-text search above already reaches `channel`, so a channel FILTER
  // is not about finding a word — it is about the one operation this page
  // exists for and could not do: **separating people from machines.** CLAUDE.md
  // records the dashboard reporting 289 questions when real human usage was 37,
  // and names the rule (*"the `api` channel is not adoption"*). One click now
  // does that, instead of reading the channel column and doing it by eye.
  //
  // Rating had no filter at all, and it is the quality-review workflow: *"show
  // me the answers somebody marked wrong"*. Three states, not two —
  // `rating` is `smallint check (rating in (-1,1))` and NULL means nobody
  // said. **Unrated is offered as its own choice rather than folded in with
  // the approved**, the same rule the feedback reports already follow: treating
  // silence as approval is how a feedback system lies.
  const channel = one(searchParams.channel);
  const rating = one(searchParams.rating);
  if (channel) query = query.eq("channel", channel);
  if (rating === "up") query = query.eq("rating", 1);
  else if (rating === "down") query = query.eq("rating", -1);
  else if (rating === "unrated") query = query.is("rating", null);

  // `error` destructured — PostgREST answers a bad column with an error and a
  // null `data`, which renders here as "nobody has asked anything". On the page
  // that IS the adoption measure, that is the most misleading empty state in
  // the console.
  const { data: conversations, count, error } = await query.range(
    (state.page - 1) * state.perPage,
    state.page * state.perPage - 1
  );

  const askerIds = [
    ...new Set((conversations ?? []).map((c) => c.requested_by_employee_id).filter(Boolean)),
  ];
  const { data: askers } = askerIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", askerIds)
    : { data: [] };
  const askerName = Object.fromEntries((askers ?? []).map((a) => [a.id, a.full_name]));

  // ── THE FILTER OPTIONS, WITH COUNTS ──────────────────────────────────────
  //
  // Counts are the point, not decoration: "api 1,249 · mira-lark 219" is the
  // machine-versus-people split stated on the screen, which is the fact this
  // page kept getting read wrong without. Two narrow columns over a bounded
  // window rather than a GROUP BY, because PostgREST has no aggregate and the
  // window is what keeps this from re-reading the table as it grows.
  //
  // **The cap is named on screen when it bites** rather than silently
  // truncating — a count that quietly stops being the whole picture is the
  // dashboard-overstating-itself failure in a smaller costume.
  const OPTION_WINDOW = 5000;
  const { data: facetRows } = await supabase
    .from("ai_conversations")
    .select("channel, rating")
    .order("created_at", { ascending: false })
    .limit(OPTION_WINDOW);
  const facets = facetRows ?? [];
  const channelCounts = new Map<string, number>();
  let up = 0;
  let down = 0;
  let unrated = 0;
  for (const r of facets) {
    const c = String(r.channel ?? "—");
    channelCounts.set(c, (channelCounts.get(c) ?? 0) + 1);
    if (r.rating === 1) up++;
    else if (r.rating === -1) down++;
    else unrated++;
  }
  const channelOptions = [...channelCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, label: value, count }));
  const filterGroups = [
    { key: "channel", label: "Channel", options: channelOptions },
    {
      key: "rating",
      label: "Rating",
      options: [
        { value: "up", label: "👍 helpful", count: up },
        { value: "down", label: "👎 wrong", count: down },
        // Never folded in with the approved: silence is not approval.
        { value: "unrated", label: "not rated", count: unrated },
      ],
    },
  ];
  const activeFilters = { channel, rating };

  // ── 2.11.2.8 — EXPORT THE CURRENT FILTERED VIEW ──────────────────────────
  //
  // The rows the filters match, not the page on screen. PAGED through
  // `collectExportIds` rather than one wide `.range()`: measured before
  // shipping, a single range returned exactly 1,000 ids against a real 1,896,
  // because PostgREST enforces a server-side `max-rows` that a wider range
  // does not lift — so the export would have been short while looking whole.
  //
  // The filters are rebuilt rather than shared with the query above: a second
  // query that drifted would export a different set from the one being looked
  // at, which is worse than offering no button.
  const { ids: matchedIds, hitCeiling } = await collectExportIds(
    supabase,
    "ai_conversations",
    (base) => {
      let x = base;
      if (state.q) {
        const needle = state.q.replace(/[,()]/g, " ").trim();
        x = x.or(`question.ilike.%${needle}%,channel.ilike.%${needle}%,model_used.ilike.%${needle}%`);
      }
      if (channel) x = x.eq("channel", channel);
      if (rating === "up") x = x.eq("rating", 1);
      else if (rating === "down") x = x.eq("rating", -1);
      else if (rating === "unrated") x = x.is("rating", null);
      return x;
    }
  );

  // ── WHICH TOOLS RAN, AND WHETHER ANY FAILED (2.4.6.1 / 2.4.6.3) ──────────
  //
  // For the VISIBLE PAGE only. Loading every trace to render fifty rows would
  // read the whole table to show one screen, and `tool_calls` is the largest
  // thing here after tickets.
  //
  // 2.4.6.3 asked for "failures with the error". The error text already lives
  // on the detail page; what was missing was any way to FIND a failed turn
  // without opening fifty of them one at a time. A column that marks the
  // failures is that, and it costs one query.
  const pageIds = (conversations ?? []).map((c) => c.id);
  const { data: pageCalls, error: callsError } = pageIds.length
    ? await supabase
        .from("tool_calls")
        .select("conversation_id, tool_name, ok")
        .in("conversation_id", pageIds)
    : { data: [], error: null };
  if (callsError) {
    // Not fatal — the list is still worth showing without it. Logged rather
    // than swallowed, because an empty tools column and a broken query look
    // identical on screen.
    console.error("[admin/questions] could not load the tool trace", callsError.message);
  }
  const toolsByConversation = new Map<string, { total: number; failed: number }>();
  for (const call of pageCalls ?? []) {
    const key = String(call.conversation_id);
    const entry = toolsByConversation.get(key) ?? { total: 0, failed: 0 };
    entry.total += 1;
    if (call.ok === false) entry.failed += 1;
    toolsByConversation.set(key, entry);
  }

  // ── TODAY'S SPEND AGAINST THE CAP (2.4.6.4) ──────────────────────────────
  //
  // The cap is enforced in `lib/brain/limits.ts` and, until 13.6, was computed
  // by a query that could silently return nothing and read as $0 spent. It is
  // worth SEEING for the same reason it is worth fixing: a control nobody can
  // observe is one nobody notices has stopped working.
  //
  // Singapore day boundary, matching the cap itself — a UTC day would report a
  // different number than the one doing the refusing for eight hours daily.
  const sgNow = new Date(Date.now() + 8 * 3_600_000);
  const startOfDaySg = new Date(
    Date.UTC(sgNow.getUTCFullYear(), sgNow.getUTCMonth(), sgNow.getUTCDate()) - 8 * 3_600_000
  ).toISOString();
  const { data: todayRows } = await supabase
    .from("ai_conversations")
    .select("cost_usd")
    .gte("created_at", startOfDaySg)
    .not("cost_usd", "is", null)
    .limit(1000);
  const spentToday = (todayRows ?? []).reduce((a, r) => a + Number(r.cost_usd ?? 0), 0);
  const { data: capRow } = await supabase
    .from("assistants")
    .select("spend_cap_usd")
    .eq("key", "mira")
    .maybeSingle();
  const spendCap = capRow?.spend_cap_usd != null ? Number(capRow.spend_cap_usd) : null;

  const total = count ?? 0;

  return (
    <>
      <PageHeader
        title="Questions"
        description={
          <>
            Everything asked, on every channel. This is also the adoption measure: a Brain nobody asks
            is a failed project however good the schema is. For whether the answers were any good, see{" "}
            <Link href="/admin/platform/quality" className="text-brand hover:underline">
              answer quality
            </Link>
            .
          </>
        }
      />

      {/* ── TODAY'S SPEND AGAINST THE CAP (2.4.6.4) ───────────────────────────
          The cap refuses questions when it is reached, and until 13.6 it was
          computed by a query that could silently return nothing and read as
          $0 spent. A control nobody can observe is one nobody notices has
          stopped working, so it is on the screen rather than only in code.

          Singapore day, matching the cap itself — a UTC day would show a
          different number from the one doing the refusing for eight hours
          every day. */}
      <div className="mt-4 flex items-baseline gap-3 rounded-md border border-border bg-muted/30 px-4 py-3">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">Spent today</span>
        <span className="tabular text-base font-medium">${spentToday.toFixed(2)}</span>
        {spendCap == null ? (
          <>
            {/* SHOWN, NOT HIDDEN. Measured 2026-08-29: `spend_cap_usd` is NULL
                on all eight assistants, so `limits.ts` skips the check
                entirely and nothing caps anything. The first version of this
                banner rendered only when a cap existed — which made the
                ABSENCE of a cap invisible, and an absent control that nobody
                can see is the failure this console already records about
                `client.money` and `channels.config`.

                Roadmap 10.2.4 says the same thing from the other side:
                "spend_cap_usd exists and is unused". */}
            <span className="text-xs text-muted-foreground">
              no cap set — nothing limits spend today
            </span>
            <Badge tone="warning">unset</Badge>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              of ${spendCap.toFixed(2)} cap
              {spentToday >= spendCap ? " — reached, MIRA is refusing questions" : ""}
            </span>
            {spentToday >= spendCap * 0.8 && spentToday < spendCap && (
              <Badge tone="warning">over 80%</Badge>
            )}
            {spentToday >= spendCap && <Badge tone="danger">capped</Badge>}
          </>
        )}
      </div>

      <Panel
        title="Questions"
        count={total}
        actions={
          <div className="flex items-center gap-3">
            {/* Through the AUDITED endpoint — 2.11.2.8's actual requirement was
                "using the audited export endpoint rather than a second path out
                of the database". The rows carry real questions and answers, so
                the throttle, the alert and the audit row all still apply. */}
            <ExportView
              table="ai_conversations"
              ids={matchedIds}
              label="Export this view"
              disabledReason={
                hitCeiling
                  ? `${total.toLocaleString()} questions match, and export stops at ${EXPORT_CEILING.toLocaleString()}. Filter by channel or search first.`
                  : undefined
              }
            />
            <SavedViews screen="questions" />
          </div>
        }
        toolbar={
        <div className="flex w-full flex-col gap-2">
          <ListSearch
            basePath="/admin/activity/questions"
            state={state}
            placeholder="Search question, channel or model…"
            total={total}
            shown={conversations?.length ?? 0}
            /* Without this, searching silently clears the active filter and
               returns the full list — which reads as the filter breaking
               rather than as a lost parameter. */
            extra={activeFilters}
          />
          <ListFilters
            basePath="/admin/activity/questions"
            state={state}
            extra={activeFilters}
            groups={filterGroups}
          />
          {facets.length >= OPTION_WINDOW && (
            <p className="text-xs text-muted-foreground">
              Counts are over the most recent {OPTION_WINDOW.toLocaleString()} questions, not all{" "}
              {total.toLocaleString()} — the filters themselves still search everything.
            </p>
          )}
        </div>
        }
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["When", "Who", "Channel", "Question", "Model", "Took", "Tools", "Cost"].map((h) => (
                <TH key={h}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {/* A read failure and an empty result mean opposite things here:
                this list IS the adoption measure, so "nobody asked anything"
                is a conclusion somebody might act on. Never let a PostgREST
                error render as that. */}
            {error && (
              <tr>
                <TD colSpan={8} className="py-8 text-center text-sm text-destructive">
                  The questions could not be read: {error.message}. This is <strong>not</strong> the
                  same as nobody having asked anything — do not read this as usage.
                </TD>
              </tr>
            )}
            {!error && !conversations?.length && (
              <tr>
                <TD colSpan={8} className="py-8 text-center text-muted-foreground">
                  Nothing matches that.
                </TD>
              </tr>
            )}
            {(conversations ?? []).map((c) => (
              <TR key={c.id}>
                <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  {when(c.created_at)}
                </TD>
                <TD className="text-xs text-muted-foreground">
                  {askerName[c.requested_by_employee_id ?? ""] ?? (
                    <span
                      className="text-muted-foreground/60"
                      title="No employee resolved — a service caller or an unmatched sender"
                    >
                      —
                    </span>
                  )}
                </TD>
                <TD className="text-xs text-muted-foreground">{c.channel}</TD>
                <TD className="max-w-[320px]">
                  <Link href={`/admin/activity/questions/${c.id}`} className="text-brand hover:underline">
                    {c.question}
                  </Link>
                </TD>
                <TD className="font-mono text-[11px] text-muted-foreground">{c.model_used}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  {c.latency_ms != null ? `${(c.latency_ms / 1000).toFixed(1)}s` : "—"}
                </TD>
                {/* 2.4.6.1 / 2.4.6.3. A FAILED tool is called out rather than
                    counted in, because "6 tools" and "6 tools, 2 of which
                    errored" are different turns and only one needs looking at.
                    The error text itself stays on the detail page — this is
                    how you FIND the row worth opening. */}
                <TD className="whitespace-nowrap text-xs">
                  {(() => {
                    const t = toolsByConversation.get(c.id);
                    if (!t) return <span className="text-muted-foreground/60">—</span>;
                    if (t.failed > 0) {
                      return (
                        <Badge tone="danger">
                          {t.failed} of {t.total} failed
                        </Badge>
                      );
                    }
                    return <span className="text-muted-foreground tabular">{t.total}</span>;
                  })()}
                </TD>
                {/* Four decimals: a question costs ~$0.005, so two would round
                    most of them to $0.01 or $0.00 and make the column useless
                    for telling a cheap turn from a free one. */}
                <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  {c.cost_usd != null ? `${Number(c.cost_usd).toFixed(4)}` : "—"}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      <Pager basePath="/admin/activity/questions" state={state} total={total} />
    </>
  );
}
