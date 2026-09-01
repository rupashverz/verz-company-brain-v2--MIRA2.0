import Link from "next/link";
import { notFound } from "next/navigation";
import { ThumbsUp, ThumbsDown, AlertTriangle, SearchX } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { money, when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * One question, and the path MIRA took to answer it. Roadmap §2.11.3.3.
 *
 * WHY THIS SCREEN EXISTS. Every tool call has been recorded since migration
 * 0049 — which tool, what arguments, how many rows came back, how long, and any
 * error — and the only way to read it was `npm run trace` from a terminal.
 * That is the difference between "MIRA gave a rubbish answer" and a diagnosis,
 * and it was behind a command line.
 *
 * `result_rows` IS THE MOST DIAGNOSTIC THING HERE, which is why it gets a
 * column of its own rather than being folded into the summary. A tool that
 * ERRORS and a tool that comes back EMPTY look identical from the answer and
 * are completely different problems: one is a bug, the other is a search too
 * narrow to find something that is there. The Sree Narayana Mission case was
 * five searches returning zero rows against a client that was in the database
 * the whole time.
 *
 * THE TRACE HAS NO FOREIGN KEY TO THE CONVERSATION, deliberately (0049): the
 * conversation row is written after the answer completes, so a question that
 * died mid-loop would have had its trace rejected — and that is the trace most
 * worth keeping. So this is a lookup by id rather than a join, and a trace
 * whose conversation is missing is a real state rather than an error.
 */
export default async function QuestionDetailPage({ params }: { params: { id: string } }) {
  await requireAdmin();

  const supabase = supabaseService();

  const { data: conversation } = await supabase
    .from("ai_conversations")
    .select(
      "id, channel, question, answer, model_used, latency_ms, cost_usd, input_tokens, output_tokens, cached_input_tokens, rating, rating_note, rated_at, created_at, requested_by_employee_id, client_id, figure_check"
    )
    .eq("id", params.id)
    .maybeSingle();
  if (!conversation) notFound();

  const [{ data: trace }, { data: asker }, { data: client }] = await Promise.all([
    supabase
      .from("tool_calls")
      .select("id, seq, round, tool_name, arguments, ok, result_summary, result_rows, error, duration_ms, created_at")
      .eq("conversation_id", params.id)
      .order("seq"),
    conversation.requested_by_employee_id
      ? supabase
          .from("employees")
          .select("id, full_name")
          .eq("id", conversation.requested_by_employee_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    conversation.client_id
      ? supabase.from("clients").select("id, name").eq("id", conversation.client_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const calls = trace ?? [];
  const deadEnds = calls.filter((c) => c.ok && c.result_rows === 0);
  // Read defensively: the column is jsonb and an older row has NULL, which
  // must produce an empty list and not a crash on `.unsupported`.
  const figureFlags: string[] = Array.isArray(
    (conversation.figure_check as { unsupported?: unknown } | null)?.unsupported
  )
    ? ((conversation.figure_check as { unsupported: string[] }).unsupported as string[])
    : [];
  const errors = calls.filter((c) => !c.ok);
  const toolMs = calls.reduce((n, c) => n + (c.duration_ms ?? 0), 0);
  const totalMs = conversation.latency_ms ?? 0;

  return (
    <>
      <PageHeader
        title="Question"
        description={conversation.question ?? "(no question text recorded)"}
        crumbs={[
          { label: "Activity", href: "/admin/activity" },
          { label: "Questions", href: "/admin/activity/questions" },
          { label: "This question" },
        ]}
      />

      {conversation.rating === -1 && (
        <Callout tone="danger" icon={<ThumbsDown className="size-4" />} className="mb-4">
          <div className="font-medium">Marked unhelpful by the person who asked</div>
          {conversation.rating_note ? (
            <p className="mt-1">&ldquo;{conversation.rating_note}&rdquo;</p>
          ) : (
            <p className="mt-1 text-muted-foreground">
              No reason given. The note is optional and is the most valuable thing here when it is
              filled in.
            </p>
          )}
        </Callout>
      )}

      {deadEnds.length > 0 && (
        <Callout tone="warning" icon={<SearchX className="size-4" />} className="mb-4">
          <div className="font-medium">
            {deadEnds.length} search{deadEnds.length === 1 ? "" : "es"} came back with nothing
          </div>
          <p className="mt-1">
            That is a failure whether or not anyone said so, and it has two causes worth separating:
            the record is genuinely not in the Brain, or the search was too narrow to find one that
            is. The arguments below usually make it obvious which.
          </p>
        </Callout>
      )}

      {/* ── 6.15.5 — FIGURES THE TOOLS DID NOT SUPPORT ────────────────────
          Rendered only when something was flagged. NULL means NOT CHECKED and
          `checked: 0` means the answer quoted no dates or amounts; neither is
          a finding, and a green "all figures verified" line on a turn that was
          never checked is the exact defect this column's three states exist to
          prevent. Silence here means nothing to say. */}
      {figureFlags.length > 0 && (
        <Callout tone="danger" icon={<SearchX className="size-4" />} className="mb-4">
          <div className="font-medium">
            {figureFlags.length} figure{figureFlags.length === 1 ? "" : "s"} in this answer appeared
            in no tool result: {figureFlags.join(", ")}
          </div>
          <p className="mt-1">
            The check compares dates and amounts against everything the tools returned on this turn.
            It cannot tell a real figure attached to the wrong client from a correct one — but a date
            that appears nowhere came from somewhere other than a record, and MIRA is instructed
            never to compute one. Counts are deliberately not checked: the model derives those, so
            they appear in no payload and flagging them would fire on almost every correct answer.
          </p>
        </Callout>
      )}

      <StatRow>
        <Stat
          value={totalMs ? `${(totalMs / 1000).toFixed(1)}s` : "—"}
          label="end to end"
          note={
            totalMs
              ? `${((toolMs / totalMs) * 100).toFixed(0)}% of it in tools, the rest in the model`
              : undefined
          }
        />
        <Stat value={calls.length} label="tool calls" note={`across ${new Set(calls.map((c) => c.round)).size} rounds`} />
        <Stat
          value={errors.length}
          label="tool errors"
          tone={errors.length ? "danger" : "neutral"}
        />
        <Stat
          value={conversation.cost_usd != null ? money(Number(conversation.cost_usd)) : "—"}
          label="cost"
          note={
            conversation.input_tokens != null
              ? `${conversation.input_tokens} in · ${conversation.output_tokens ?? 0} out${
                  conversation.cached_input_tokens ? ` · ${conversation.cached_input_tokens} cached` : ""
                }`
              : "no token count recorded"
          }
        />
      </StatRow>

      {/* ---- The path ---- */}
      <Panel
        className="mt-4"
        title="What MIRA did"
        count={calls.length}
        description="Every tool call, in order. result_rows is the column that matters: a tool that errors and a tool that returns nothing look identical from the answer and are completely different problems."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["#", "Round", "Tool", "Looked for", "Result", "Took"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {!calls.length && (
                <tr>
                  <TD colSpan={6} className="py-6 text-center text-muted-foreground">
                    No trace recorded. Questions answered before migration 0049, and the static
                    introduction, have none — it runs no tools.
                  </TD>
                </tr>
              )}
              {calls.map((c) => (
                <TR key={c.id}>
                  <TD className="text-xs text-muted-foreground tabular">{c.seq}</TD>
                  <TD className="text-xs text-muted-foreground tabular">{c.round}</TD>
                  <TD className="font-mono text-xs">{c.tool_name}</TD>
                  <TD className="max-w-[320px] break-words font-mono text-[11px] text-muted-foreground">
                    {c.arguments ? JSON.stringify(c.arguments) : "—"}
                  </TD>
                  <TD className="max-w-[360px] text-xs">
                    {!c.ok ? (
                      <span className="text-danger">
                        <AlertTriangle className="mr-1 inline size-3" />
                        {c.error ?? "failed"}
                      </span>
                    ) : c.result_rows === 0 ? (
                      <Badge tone="warning">found nothing</Badge>
                    ) : (
                      <>
                        <Badge tone="success" dot={false}>
                          {c.result_rows ?? "?"} row{c.result_rows === 1 ? "" : "s"}
                        </Badge>
                        {c.result_summary && (
                          <div className="mt-0.5 text-muted-foreground">{c.result_summary}</div>
                        )}
                      </>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {c.duration_ms != null ? `${c.duration_ms}ms` : "—"}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- The answer ---- */}
      <Panel
        className="mt-4"
        title="What MIRA said"
        bodyClassName="p-3"
        actions={
          conversation.rating === 1 ? (
            <Badge tone="success" dot={false}>
              <ThumbsUp className="size-3" /> helpful
            </Badge>
          ) : conversation.rating === -1 ? (
            <Badge tone="danger" dot={false}>
              <ThumbsDown className="size-3" /> unhelpful
            </Badge>
          ) : (
            <Badge dot={false}>unrated</Badge>
          )
        }
      >
        <p className="whitespace-pre-wrap text-[13px] leading-relaxed">
          {conversation.answer ?? "(no answer recorded — the question may have failed mid-loop)"}
        </p>
      </Panel>

      <p className="mt-4 flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>{when(conversation.created_at)}</span>
        <span>· {conversation.channel}</span>
        <span>
          ·{" "}
          {asker ? (
            <Link href={`/admin/people/${asker.id}`} className="text-brand hover:underline">
              {asker.full_name}
            </Link>
          ) : (
            "no employee resolved"
          )}
        </span>
        <span>
          · <code>{conversation.model_used ?? "no model"}</code>
        </span>
        {client && (
          <span>
            ·{" "}
            <Link href={`/admin/clients/${client.id}`} className="text-brand hover:underline">
              {client.name}
            </Link>
          </span>
        )}
      </p>
    </>
  );
}
