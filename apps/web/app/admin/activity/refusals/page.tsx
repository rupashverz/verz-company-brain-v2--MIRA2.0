import { supabaseService } from "@/lib/supabase";
import { Panel } from "@/components/ui/panel";
import { SavedViews } from "@/components/admin/saved-views";
import { requireAdmin } from "@/lib/admin/guard";
import { readListState, Pager } from "@/lib/admin/list-controls";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * Somebody asked and was turned away. Split out of Platform (§2.10.2).
 *
 * THIS IS THE SCREEN THAT SEPARATES "the bot is broken" FROM "the bot is
 * working exactly as configured". From inside a chat those two are the same
 * symptom — silence, or a short refusal — and only one of them is a fault. When
 * access control turns somebody away they do not file a ticket saying "I lack
 * the renewals capability"; they tell Rupash the bot is broken.
 *
 * It showed the most recent fifteen with no paging, which is fine while there
 * are 47 and useless the first time somebody is investigating a week they were
 * not watching.
 */
export default async function RefusalsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 50 });

  const { data: refusals, count } = await supabase
    .from("lark_events")
    .select("event_id, created_at, chat_id, sender_id, question, error", { count: "exact" })
    .eq("status", "rejected")
    .order("created_at", { ascending: false })
    .range((state.page - 1) * state.perPage, state.page * state.perPage - 1);

  const total = count ?? 0;

  return (
    <>
      <PageHeader
        title="Refused requests"
        description="Every request the access rules turned away, with the reason. A refusal and an outage are indistinguishable from a chat window, and only one of them needs fixing."
      />

      {!refusals?.length ? (
        <EmptyState tone="success" title="Nothing has been refused" />
      ) : (
      <Panel
        title="Refusals"
        count={total}
        actions={<SavedViews screen="refusals" />}
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["When", "Question", "Why it was refused"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {refusals.map((r) => (
                <TR key={r.event_id}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {when(r.created_at)}
                  </TD>
                  <TD className="max-w-[320px]">
                    {r.question ?? <span className="text-muted-foreground/60">—</span>}
                  </TD>
                  <TD className="max-w-[420px] text-xs text-danger">{r.error}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>
      )}

      <Pager basePath="/admin/activity/refusals" state={state} total={total} />
    </>
  );
}
