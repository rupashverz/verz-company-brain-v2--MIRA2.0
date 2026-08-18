import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { ThumbsUp, ThumbsDown } from "lucide-react";
import { PageHeader, SectionHeader, EmptyState } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { Triage } from "./triage";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * Answer quality — the screen for the question nothing else in the console
 * answers: is MIRA any good?
 *
 * Everything else measures the machine. Latency, tokens, cost, which model,
 * which tools, how many rows each returned. All of it can look perfect while
 * every answer is wrong.
 *
 * Two independent signals here, and the second matters more than it looks:
 *
 *   RATINGS (migration 0051) are what people actually thought. Honest, and
 *   sparse — people do not rate things. Unrated is shown as its own number
 *   rather than folded into "fine", because treating silence as approval is
 *   the easiest way to make a feedback system lie.
 *
 *   DEAD ENDS (migration 0049) need nobody to press anything. A question where
 *   `search_clients` came back with NOTHING is a question MIRA could not ground
 *   in a real client, and that is a failure whether or not the asker bothered
 *   to say so. This is the signal that works from day one, while ratings are
 *   still a trickle.
 */
export default async function QualityPage() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const [{ data: rated }, { count: totalAnswers }, { data: emptySearches }, { data: toolRows }] =
    await Promise.all([
      supabase
        .from("ai_conversations")
        .select("id, created_at, question, answer, model_used, rating, rating_note, requested_by_employee_id, channel, triaged_at, triaged_by, triage_note")
        .not("rating", "is", null)
        .gte("created_at", since)
        .order("rated_at", { ascending: false })
        .limit(50),
      supabase
        .from("ai_conversations")
        .select("id", { count: "exact", head: true })
        .gte("created_at", since),
      // The dead ends: a search that found nothing. Ordered newest first and
      // capped — this is a working list, not an archive.
      supabase
        .from("tool_calls")
        .select("conversation_id, tool_name, arguments, created_at")
        .eq("tool_name", "search_clients")
        .eq("result_rows", 0)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      supabase
        .from("tool_calls")
        .select("tool_name, ok, result_rows, duration_ms")
        .gte("created_at", since)
        .limit(1000),
    ]);

  // Names for the people who rated, in one query rather than per row.
  // Both the person who complained and the person who closed it, resolved in
  // the one query rather than two.
  const raterIds = [
    ...new Set(
      (rated ?? []).flatMap((r) => [r.requested_by_employee_id, r.triaged_by]).filter(Boolean)
    ),
  ];
  const { data: people } = raterIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", raterIds)
    : { data: [] };
  const nameById = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));

  // The questions behind the dead ends. Traces deliberately carry no foreign
  // key to ai_conversations (see 0049), so this is a lookup, not a join — and
  // a dead end with no conversation row is an answer that also FAILED, which
  // is worth seeing rather than dropping.
  const deadEndIds = [...new Set((emptySearches ?? []).map((e) => e.conversation_id))];
  const { data: deadEndConversations } = deadEndIds.length
    ? await supabase
        .from("ai_conversations")
        .select("id, created_at, question, answer, rating")
        .in("id", deadEndIds.slice(0, 40))
    : { data: [] };
  const conversationById = Object.fromEntries((deadEndConversations ?? []).map((c) => [c.id, c]));

  const helpful = (rated ?? []).filter((r) => r.rating === 1).length;
  const unhelpful = (rated ?? []).filter((r) => r.rating === -1).length;
  const total = totalAnswers ?? 0;

  // Tool health, the same aggregate as scripts/trace-report.mjs. Here because
  // Rupash is not going to run a CLI, and this is the number that turns "MIRA
  // is sometimes wrong" into something with a fix attached.
  const byTool = new Map<string, { calls: number; errors: number; empty: number; ms: number[] }>();
  for (const r of toolRows ?? []) {
    let t = byTool.get(r.tool_name);
    if (!t) byTool.set(r.tool_name, (t = { calls: 0, errors: 0, empty: 0, ms: [] }));
    t.calls++;
    if (!r.ok) t.errors++;
    else if (r.result_rows === 0) t.empty++;
    t.ms.push(r.duration_ms ?? 0);
  }

  return (
    <>
      <PageHeader
        title="Answer quality"
        description="Last 30 days. Everything else in this console measures the machine: latency, tokens, cost, which model. All of that can look perfect while the answers are wrong. This page is the two signals that say whether MIRA is actually useful."
      />

      {/* ---- Ratings ---- */}
      <Panel
        title="What people said"
        description="A rating comes from the person who asked: thumbs in the web chat, or a bare “wrong” or “thanks” reply in Lark. Unrated is not neutral — most answers are never rated, so the figure that matters is how many were rated at all, not the ratio between them."
        bodyClassName="p-3"
      >
      <StatRow>
        <Stat
          value={helpful + unhelpful}
          secondary={`/ ${total}`}
          label="answers rated"
          note={
            total > 0
              ? `${(((helpful + unhelpful) / total) * 100).toFixed(0)}% coverage. The rest said nothing, which is not approval.`
              : undefined
          }
        />
        <Stat value={helpful} label="helpful" tone={helpful ? "success" : "neutral"} />
        <Stat value={unhelpful} label="unhelpful" tone={unhelpful ? "danger" : "neutral"} />
      </StatRow>

      {rated && rated.length > 0 ? (
        <TableWrap className="mt-4 max-w-5xl">
          <Table>
            <TBody>
              {rated.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {r.created_at.slice(0, 16).replace("T", " ")}
                  </TD>
                  <TD className="whitespace-nowrap">
                    {/* The verdict carries an icon and a word. It used to be
                        colour plus SHOUTING — "UNHELPFUL" in caps — which is
                        the same information twice for sighted readers and none
                        of it for anyone else. */}
                    {r.rating === 1 ? (
                      <Badge tone="success" dot={false}>
                        <ThumbsUp className="size-3" /> helpful
                      </Badge>
                    ) : (
                      <Badge tone="danger" dot={false}>
                        <ThumbsDown className="size-3" /> unhelpful
                      </Badge>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">
                    {nameById[r.requested_by_employee_id ?? ""] ?? "—"}
                  </TD>
                  <TD>
                    <Link href={`/admin/activity/questions/${r.id}`} className="text-brand hover:underline">
                      {r.question}
                    </Link>
                    {r.rating_note && (
                      <div className="mt-1 text-danger">&ldquo;{r.rating_note}&rdquo;</div>
                    )}
                    {r.rating === -1 && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {(r.answer ?? "").replace(/\s+/g, " ").slice(0, 220)}…
                      </div>
                    )}
                  </TD>
                  <TD className="text-right">
                    {r.rating === -1 && (
                      <Triage
                        id={r.id}
                        triagedAt={r.triaged_at}
                        triageNote={r.triage_note}
                        triagedByName={nameById[r.triaged_by ?? ""] ?? null}
                      />
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      ) : (
        <EmptyState
          className="mt-4"
          title="Nothing rated yet"
          description="The thumbs are in the web chat and a bare “wrong” works in Lark. Until people use them, the section below is the only quality signal there is — and it is the one that needs nobody to do anything."
        />
      )}

      </Panel>

      {/* ---- Dead ends ---- */}
      <Panel
        className="mt-4"
        count={emptySearches?.length ?? 0}
        title="Questions MIRA could not ground"
        description="Every one of these is a question where search_clients came back with nothing. That is a failure whether or not anyone said so, and it has exactly two causes worth separating: the client is genuinely not in the Brain, or the search is too narrow to find one that is."
      >
      {emptySearches && emptySearches.length > 0 ? (
        <TableWrap className="max-w-5xl">
          <Table>
            <TBody>
            {emptySearches.map((e, i) => {
              const c = conversationById[e.conversation_id];
              const query = (e.arguments as { query?: string } | null)?.query ?? "";
              return (
                <TR key={`${e.conversation_id}-${i}`}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {e.created_at.slice(0, 16).replace("T", " ")}
                  </TD>
                  <TD className="font-mono text-xs text-danger">{query}</TD>
                  <TD>
                    {c ? (
                      <>
                        <div>{c.question}</div>
                        {c.rating === -1 && (
                          <div className="mt-0.5 text-xs text-danger">rated unhelpful</div>
                        )}
                      </>
                    ) : (
                      // 0049 keeps traces without a conversation row on purpose:
                      // the answer died before it could be logged.
                      <span className="text-danger">
                        the answer failed before it could be logged — the trace is all there is
                      </span>
                    )}
                  </TD>
                </TR>
              );
            })}
            </TBody>
          </Table>
        </TableWrap>
      ) : (
        <EmptyState
          tone="success"
          title="No dead ends in the last 30 days"
          description="Every search found something."
        />
      )}

      </Panel>

      {/* ---- Tool health ---- */}
      <Panel
        className="mt-4"
        title="Tool health"
        count={byTool.size}
        description="How each tool behaved, from the traces. A tool that errors and a tool that returns nothing look identical from the answer and are completely different problems: one is a bug, the other is a search that needs loosening or a corpus that needs filling."
      >
      <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["Tool", "Calls", "Errors", "Came back empty", "Median"].map((h) => (
                <TH key={h}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {[...byTool.entries()]
              .sort((a, b) => b[1].calls - a[1].calls)
              .map(([name, t]) => {
                const ms = t.ms.sort((a, b) => a - b);
                const median = ms.length ? ms[Math.floor(ms.length / 2)] : 0;
                return (
                  <TR key={name}>
                    <TD className="font-mono text-xs">{name}</TD>
                    <TD className="tabular">{t.calls}</TD>
                    <TD className={t.errors ? "text-danger tabular" : "text-muted-foreground tabular"}>
                      {t.errors} {t.calls ? `(${((t.errors / t.calls) * 100).toFixed(0)}%)` : ""}
                    </TD>
                    <TD
                      className={
                        t.empty ? "text-warning-foreground tabular" : "text-muted-foreground tabular"
                      }
                    >
                      {t.empty} {t.calls ? `(${((t.empty / t.calls) * 100).toFixed(0)}%)` : ""}
                    </TD>
                    <TD className="text-muted-foreground tabular">{median}ms</TD>
                  </TR>
                );
              })}
            {byTool.size === 0 && (
              <tr>
                <TD colSpan={5} className="py-6 text-center text-muted-foreground">
                  No tool calls recorded yet.
                </TD>
              </tr>
            )}
          </TBody>
        </Table>
      </TableWrap>
      </Panel>

      <p className="mt-8 text-xs text-muted-foreground">
        Traces are summaries, never payloads — see migration 0049 for why.{" "}
        <Link href="/admin/platform" className="text-brand hover:underline">
          Back to Platform
        </Link>
      </p>
    </>
  );
}
