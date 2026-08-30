import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { SavedViews } from "@/components/admin/saved-views";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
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

  const { data: conversations, count } = await query.range(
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
        actions={<SavedViews screen="questions" />}
        toolbar={
        <ListSearch
          basePath="/admin/activity/questions"
          state={state}
          placeholder="Search question, channel or model…"
          total={total}
          shown={conversations?.length ?? 0}
        />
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
            {!conversations?.length && (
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
