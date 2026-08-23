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

  // READS `v_refusals`, NOT `lark_events` (15.1.6).
  //
  // This page is headed "Every request the access rules turned away" and read
  // the Lark webhook's own delivery ledger — so it showed Lark and was blind to
  // the web console and to API callers, two of the three doors, while stating a
  // total. A screen that says "every" and means "one third" is worse than one
  // that says nothing, because it is the screen somebody checks before
  // concluding that nobody is being blocked.
  //
  // The two sources are COMPLEMENTARY. `access_refusals` holds the ask route's
  // three returns; `lark_events` holds refusals the webhook makes before
  // calling anything — the mention gate, group approval, the DM allowlist. The
  // union lives in the view rather than here, for the reason `v_service_expiry`
  // does: two callers building it separately eventually build two different
  // ones, and paging across two tables is a merge this page should not own.
  const { data: refusals, count } = await supabase
    .from("v_refusals")
    .select("source, created_at, channel, reason, identity_hint, question, detail", { count: "exact" })
    .order("created_at", { ascending: false })
    .range((state.page - 1) * state.perPage, state.page * state.perPage - 1);

  const total = count ?? 0;

  return (
    <>
      <PageHeader
        title="Refused requests"
        description="Every request turned away, from every door — Lark, the web console and the API — with the reason and where it came from. A refusal and an outage are indistinguishable from a chat window, and only one of them needs fixing."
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
                {["When", "Where", "Who", "Question", "Why it was refused"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {refusals.map((r, i) => (
                // No stable id: the view unions two tables whose keys are a uuid
                // and a Lark event_id. Index is honest here — the list is
                // read-only, ordered, and never reordered client-side.
                <TR key={`${r.source}-${r.created_at}-${i}`}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {when(r.created_at)}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">
                    {r.channel}
                    {r.source === "lark_transport" && (
                      <span
                        className="ml-1 text-muted-foreground/60"
                        title="Refused by the Lark webhook before the Brain was called — the mention gate, group approval, or the DM allowlist."
                      >
                        · transport
                      </span>
                    )}
                  </TD>
                  <TD className="max-w-[200px] truncate text-xs text-muted-foreground" title={r.identity_hint ?? ""}>
                    {r.identity_hint ?? <span className="text-muted-foreground/60">—</span>}
                  </TD>
                  <TD className="max-w-[300px]">
                    {r.question ?? <span className="text-muted-foreground/60">—</span>}
                  </TD>
                  <TD className="max-w-[380px] text-xs text-danger">
                    {/* The category, then the specifics. A Lark transport row
                        carries no category worth showing — its reason is the
                        source — so only the detail appears. */}
                    {r.reason !== "lark_transport" && (
                      <span className="font-medium">{r.reason}</span>
                    )}
                    {r.reason !== "lark_transport" && r.detail ? " · " : ""}
                    {r.detail}
                  </TD>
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
