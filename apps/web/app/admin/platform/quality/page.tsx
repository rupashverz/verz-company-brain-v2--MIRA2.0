import Link from "next/link";
import { LOW_CONFIDENCE } from "@/lib/brain/answer-confidence";
import { Panel } from "@/components/ui/panel";
import { ThumbsUp, ThumbsDown } from "lucide-react";
import { PageHeader, SectionHeader, EmptyState } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { Triage } from "./triage";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { when } from "@/lib/ui";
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

  const [
    { data: rated },
    { count: totalAnswers },
    { data: emptySearches },
    { data: toolRows },
    { data: lowConfidence },
  ] =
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
      // 16.E.11 — turns that answered on little or no evidence. BROADER than
      // the dead-end query above, which only watches `search_clients`:
      // measured on the real corpus, 4 of the 6 low-confidence human turns
      // are invisible to it, because their empty tool was
      // `expiring_services` or `client_360` instead.
      //
      // HUMAN ONLY. The api channel is eval traffic, and a quality screen
      // that counts our own test runs is the failure this console shipped
      // with once — "289 questions this week" where 252 were machine.
      supabase
        .from("ai_conversations")
        .select("id, created_at, question, answer, confidence, confidence_reasons, channel")
        .neq("channel", "api")
        .not("confidence", "is", null)
        .lt("confidence", LOW_CONFIDENCE)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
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

  // ── A TOOL THAT NEVER FIRED HAS NO ROWS, SO IT CANNOT APPEAR (2.4.2.4) ───
  //
  // The table above is built from `tool_calls`, which means a tool nobody
  // called is invisible in exactly the way that matters: **it looks like it is
  // not there rather than like it is not working.** Absence corroborating
  // nothing is the CP8 shape this repo keeps re-finding.
  //
  // Measured 2026-08-29 over all 1,691 traces ever recorded: `client_tickets`
  // is enabled on an agent and has been called **zero times**. It is not free
  // — the tool array leads Moonshot's cached prefix (16.A.8), so every unused
  // tool is prompt tokens on every question, and one more option for the model
  // to pick wrongly.
  //
  // So the enabled set is joined in, and anything with no calls is listed at
  // zero rather than omitted.
  const { data: enabledTools } = await supabase
    .from("assistant_tools")
    .select("tool_name")
    .eq("enabled", true);
  const neverCalled = [
    ...new Set(
      (enabledTools ?? [])
        .map((t) => t.tool_name as string)
        .filter((name) => !byTool.has(name))
    ),
  ].sort();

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
                    {when(r.created_at)}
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

      {/* ---- Answered on little or no evidence (16.E.11) ---- */}
      <Panel
        className="mt-4"
        count={lowConfidence?.length ?? 0}
        title="Answers that rested on nothing"
        description={`Every tool MIRA ran came back empty, or one of them errored, and she answered anyway. Scored from the trace of what actually executed, never from the model's own opinion of itself — so it measures whether the answer had EVIDENCE, not whether it was right. Broader than the dead-end list below, which only watches search_clients: most of these failed on a different tool. Below ${LOW_CONFIDENCE}, human questions only.`}
      >
      {lowConfidence && lowConfidence.length > 0 ? (
        <TableWrap className="max-w-5xl">
          <Table>
            <TBody>
              {lowConfidence.map((c) => (
                <TR key={c.id}>
                  <TD className="align-top whitespace-nowrap text-xs text-muted">
                    {new Date(c.created_at as string).toLocaleDateString("en-SG", { day: "2-digit", month: "short" })}
                  </TD>
                  <TD className="align-top">
                    <div className="font-medium">{c.question as string}</div>
                    <div className="mt-1 text-xs text-muted line-clamp-2">{c.answer as string}</div>
                  </TD>
                  <TD className="align-top whitespace-nowrap">
                    {/* The REASON, not just the number. A score with no stated
                        cause is one nobody can act on — "it found nothing" and
                        "a tool broke" need different fixes. */}
                    <Badge tone={Number(c.confidence) === 0 ? "danger" : "warning"}>
                      {((c.confidence_reasons as string[]) ?? []).join(", ") || String(c.confidence)}
                    </Badge>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      ) : (
        <EmptyState
          title="Nothing answered on empty evidence"
          tone="success"
          description="Every question in the last 30 days had at least one tool return something. That is the good state, not a missing feature."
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
                    {when(e.created_at)}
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
            {/* ENABLED AND NEVER CALLED. Listed at zero rather than omitted:
                a tool with no rows is absent from a table built from rows, and
                "not there" reads as "not a tool" instead of "a tool nobody
                uses". Every one of these is prompt tokens on every question —
                the tool array leads the cached prefix (16.A.8) — and one more
                option for the model to pick wrongly. */}
            {neverCalled.map((name) => (
              <TR key={`never-${name}`}>
                <TD className="font-mono text-[11px]">{name}</TD>
                <TD className="tabular">
                  <Badge tone="warning">never called</Badge>
                </TD>
                <TD className="text-muted-foreground tabular">—</TD>
                <TD className="text-muted-foreground tabular">—</TD>
                <TD className="text-muted-foreground tabular">—</TD>
              </TR>
            ))}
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
