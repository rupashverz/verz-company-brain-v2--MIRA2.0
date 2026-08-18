import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { SavedViews } from "@/components/admin/saved-views";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, ListSearch, Pager } from "@/lib/admin/list-controls";
import { PageHeader } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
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
    .select("id, channel, question, model_used, latency_ms, created_at, requested_by_employee_id, rating", {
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
              {["When", "Who", "Channel", "Question", "Model", "Took"].map((h) => (
                <TH key={h}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {!conversations?.length && (
              <tr>
                <TD colSpan={6} className="py-8 text-center text-muted-foreground">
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
