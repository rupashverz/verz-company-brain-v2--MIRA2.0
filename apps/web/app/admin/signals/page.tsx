import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { when } from "@/lib/ui";
import { requireAdmin } from "@/lib/admin/guard";
import { bareDomain, SIGNAL_TYPES } from "@/lib/brain/signal-detect";

export const dynamic = "force-dynamic";

/**
 * LEARNING SIGNAL — the reader that ships with migration 0119.
 *
 * §13, and the reason 16.E.2 is gated on this item rather than the other way
 * round: a signals table nothing reads is the defect this repo keeps finding.
 * `client.money` gated nothing for two days, `model_providers.status` changed
 * nothing, three `channels.config` keys were read by nobody, and
 * `laravel_client_id` was called the join key at 0% populated. This page is the
 * thing that stops `learning_signals` becoming the fifth.
 *
 * ── WHAT THIS PAGE IS FOR, WHICH IS NOT THE SAME AS /admin/platform/quality ─
 *
 * That page answers *"is MIRA any good?"* from two live queries. This one
 * answers *"what has been captured for learning, and is any of it usable
 * yet?"* — a different question with a different failure mode. The number that
 * matters here is not how many signals there are; it is **how many are from a
 * human**. 72% of the ledger is machine traffic and 19% is eval traffic, so a
 * signal count that did not split them would report fixture runs as staff
 * behaviour. Same rule as unrated-is-not-neutral, one table over.
 *
 * ── THE CORPUS-GAP / SEARCH-GAP SPLIT IS COMPUTED HERE, NOT STORED ──────────
 *
 * /admin/platform/quality already names this split in its own description —
 * *"the client is genuinely not in the Brain, or the search is too narrow to
 * find one that is"* — and does not make it. It is the whole difference between
 * "add this client" and "fix the search", and it is the only thing an operator
 * can act on.
 *
 * It is computed live rather than written into the row **because it changes**.
 * `CareCorner` returned nothing when it was asked and 0057 made it findable;
 * `mipoxasia.com` returned nothing and resolves today. A stored verdict would
 * be a wrong answer that arrives looking exactly like a right one, which is the
 * trap half of CLAUDE.md is about. A verdict recomputed on read cannot be
 * stale.
 *
 * **And it is honest about being an approximation.** The check is `ilike`
 * against `websites.domain` and `clients.name`, not `search_clients`, which
 * carries `@/` aliases and cannot be reached from the detector. It therefore
 * UNDER-reports findability — a contact-name or email-domain match reads as
 * absent — so "would be found now" is a floor, not a ceiling. The column says
 * so on screen rather than in a comment nobody opens.
 */

type SignalRow = {
  id: string;
  signal_type: string;
  occurred_at: string;
  detected_at: string;
  origin: string;
  conversation_id: string | null;
  source_table: string | null;
  source_ref: string | null;
  asked_by_employee_id: string | null;
  asker_hint: string | null;
  asked_by_source: string | null;
  channel_key: string | null;
  detail: Record<string, unknown> | null;
};

const TYPE_LABEL: Record<string, string> = {
  reask: "re-ask",
  dead_end: "dead end",
  refusal: "refusal",
};

const TYPE_MEANING: Record<string, string> = {
  reask: "The same person asked again within 15 minutes, after an answer that failed to find something. A repeat on its own is not here — somebody asking about two clients in a row is not a signal.",
  dead_end: "A lookup came back with nothing. Only tools whose argument names a thing: “nothing expires today” is an answer, not a dead end.",
  refusal: "Somebody was turned away for who they are. A pointer to access_refusals, never a copy of it.",
};

const TYPE_TONE: Record<string, "warning" | "danger" | "neutral"> = {
  reask: "danger",
  dead_end: "warning",
  refusal: "neutral",
};

export default async function SignalsPage() {
  // Guarded here as well as in the layout: a shared layout is not re-rendered
  // on client-side navigation, so a check that lives only there stops running
  // after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  // The table arrives with its migration, and a migration is a separate manual
  // step from a deploy (CLAUDE.md, the migrate-before-deploy window). So the
  // page must say "not applied yet" rather than render an error that reads like
  // a bug in the detector.
  const { data, error } = await supabase
    .from("learning_signals")
    .select(
      "id, signal_type, occurred_at, detected_at, origin, conversation_id, source_table, source_ref, " +
        "asked_by_employee_id, asker_hint, asked_by_source, channel_key, detail"
    )
    .order("occurred_at", { ascending: false })
    .limit(200);

  if (error) {
    const notApplied = /does not exist|could not find the (table|relation)/i.test(error.message);
    return (
      <>
        <PageHeader title="Learning signal" description="Signals captured from work already being done — no rating, no button." />
        <EmptyState
          title={notApplied ? "Migration 0119 is not applied yet" : "learning_signals could not be read"}
          description={
            notApplied
              ? "The table ships with this page. Apply supabase/migrations/0119_learning_signals.sql, then run npm run signal:backfill."
              : error.message
          }
        />
      </>
    );
  }

  // `as unknown as` because the Supabase client has no generated types for a
  // table this commit creates. Narrowing it here rather than leaving it loose
  // is what makes the rest of the page typed at all.
  const signals = (data ?? []) as unknown as SignalRow[];

  // Names for the people involved, in one query rather than per row.
  const employeeIds = [...new Set(signals.map((s) => s.asked_by_employee_id).filter(Boolean))] as string[];
  const { data: people } = employeeIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", employeeIds)
    : { data: [] };
  const nameById = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));

  // The questions behind the signals. `conversation_id` is deliberately not a
  // foreign key (0049 / 0119), so this is a lookup and not a join — and a
  // signal whose conversation is missing is an answer that DIED, which is worth
  // showing rather than dropping.
  const conversationIds = [...new Set(signals.map((s) => s.conversation_id).filter(Boolean))] as string[];
  const { data: conversations } = conversationIds.length
    ? await supabase.from("ai_conversations").select("id, question, created_at").in("id", conversationIds.slice(0, 200))
    : { data: [] };
  const conversationById = Object.fromEntries((conversations ?? []).map((c) => [c.id, c]));

  // The refusals a refusal signal points AT. The pointer is the whole design —
  // 0097 already holds the reason, the identity and the question.
  const refusalIds = [...new Set(signals.filter((s) => s.source_table === "access_refusals").map((s) => s.source_ref).filter(Boolean))] as string[];
  const { data: refusals } = refusalIds.length
    ? await supabase.from("access_refusals").select("id, reason, identity_hint, question, channel").in("id", refusalIds)
    : { data: [] };
  const refusalById = Object.fromEntries((refusals ?? []).map((r) => [r.id, r]));

  // ---- the corpus-gap / search-gap adjudication, computed on read ----------
  const needles = [
    ...new Set(
      signals
        .filter((s) => s.signal_type === "dead_end")
        .map((s) => String((s.detail as { needle?: string } | null)?.needle ?? ""))
        .filter(Boolean)
    ),
  ];
  const findableNow = new Map<string, string[]>();
  await Promise.all(
    needles.map(async (needle) => {
      const [w, c] = await Promise.all([
        supabase.from("websites").select("domain").ilike("domain", `%${bareDomain(needle)}%`).limit(2),
        supabase.from("clients").select("name").ilike("name", `%${needle}%`).limit(2),
      ]);
      // PostgREST returns an ERROR, not a partial result, for a bad column — and
      // an unchecked error reads as "no rows", which here would silently
      // reclassify every search gap as a corpus gap.
      if (w.error || c.error) return;
      findableNow.set(needle, [...(w.data ?? []).map((x) => x.domain), ...(c.data ?? []).map((x) => x.name)]);
    })
  );

  const humanSignals = signals.filter((s) => s.asked_by_source === "human");
  const byType = Object.fromEntries(
    SIGNAL_TYPES.map((t) => [
      t,
      { all: signals.filter((s) => s.signal_type === t).length, human: humanSignals.filter((s) => s.signal_type === t).length },
    ])
  ) as Record<string, { all: number; human: number }>;
  const backfilled = signals.filter((s) => s.origin === "backfill").length;
  const searchGaps = signals.filter(
    (s) => s.signal_type === "dead_end" && (findableNow.get(String((s.detail as { needle?: string } | null)?.needle ?? "")) ?? []).length > 0
  ).length;
  const deadEnds = byType.dead_end?.all ?? 0;

  return (
    <>
      <PageHeader
        title="Learning signal"
        description="What the system noticed without anybody pressing anything. 0 of 751 answers have ever been rated and 0 have ever been triaged, so this is not a supplement to explicit feedback — it is the only feedback there is. 16.E.2 reads this table."
      />

      <StatRow>
        <Stat
          value={signals.length}
          label="signals captured"
          note={
            backfilled
              ? `${backfilled} were backfilled from history and stay marked as such. A backfill counted as live capture is how a learning loop reports ten days of archaeology as ten days of progress.`
              : "All captured by a live sweep."
          }
        />
        <Stat
          value={humanSignals.length}
          secondary={`/ ${signals.length}`}
          label="from a human"
          tone={humanSignals.length ? "warning" : "neutral"}
          note="The rest are eval and machine traffic — 91% of the ledger. Counting them as staff behaviour is the same mistake as folding unrated answers into neutral."
        />
        <Stat
          value={searchGaps}
          secondary={`/ ${deadEnds}`}
          label="dead ends findable today"
          tone={searchGaps ? "danger" : "neutral"}
          note="Checked on read against today's corpus, never stored — a needle unfindable in June may be findable now. The rest are clients we genuinely do not have."
        />
      </StatRow>

      {SIGNAL_TYPES.map((type) => {
        const rows = signals.filter((s) => s.signal_type === type);
        return (
          <Panel
            key={type}
            className="mt-4"
            count={rows.length}
            title={TYPE_LABEL[type]}
            description={TYPE_MEANING[type]}
          >
            {rows.length === 0 ? (
              <EmptyState
                title={`No ${TYPE_LABEL[type]} signal recorded`}
                description="Zero rows is NOT a pass. It means this detector has never fired against real traffic, so nothing here has been proven — run npm run signal:sweep and check the detected counts."
              />
            ) : (
              <TableWrap className="max-w-5xl">
                <Table>
                  <THead>
                    <tr>
                      {["When", "Who", "Asked by", "What", type === "dead_end" ? "Findable today?" : "Why it counted"].map((h) => (
                        <TH key={h}>{h}</TH>
                      ))}
                    </tr>
                  </THead>
                  <TBody>
                    {rows.map((s) => {
                      const detail = (s.detail ?? {}) as Record<string, unknown>;
                      const conversation = s.conversation_id ? conversationById[s.conversation_id] : null;
                      const refusal = s.source_table === "access_refusals" && s.source_ref ? refusalById[s.source_ref] : null;
                      const needle = String(detail.needle ?? "");
                      const matches = findableNow.get(needle) ?? [];
                      return (
                        <TR key={s.id}>
                          <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                            {when(s.occurred_at)}
                            {s.origin === "backfill" && (
                              <div className="mt-0.5">
                                <Badge tone="neutral" dot={false}>
                                  backfilled
                                </Badge>
                              </div>
                            )}
                          </TD>
                          <TD className="whitespace-nowrap text-xs text-muted-foreground">
                            {nameById[s.asked_by_employee_id ?? ""] ??
                              (s.asker_hint ? (
                                // An inference, labelled. The ask route never
                                // resolved an employee for this row.
                                <span title="recovered from lark_events, not resolved at ask time">
                                  {s.asker_hint.slice(0, 14)}…
                                </span>
                              ) : (
                                "—"
                              ))}
                          </TD>
                          <TD className="whitespace-nowrap">
                            <Badge tone={s.asked_by_source === "human" ? TYPE_TONE[type] : "neutral"} dot={false}>
                              {s.asked_by_source ?? "unknown"}
                            </Badge>
                          </TD>
                          <TD>
                            {type === "dead_end" ? (
                              <>
                                <span className="font-mono text-xs text-danger">{needle}</span>
                                <span className="ml-2 text-xs text-muted-foreground">via {String(detail.tool ?? "")}</span>
                                {conversation ? (
                                  <div className="mt-0.5">
                                    <Link href={`/admin/activity/questions/${conversation.id}`} className="text-brand hover:underline">
                                      {conversation.question}
                                    </Link>
                                  </div>
                                ) : (
                                  <div className="mt-0.5 text-xs text-danger">
                                    the answer failed before it could be logged — the trace is all there is
                                  </div>
                                )}
                              </>
                            ) : type === "refusal" ? (
                              <>
                                <div>{refusal?.question ?? <span className="text-muted-foreground">no question recorded</span>}</div>
                                <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                                  {refusal?.identity_hint ?? s.asker_hint ?? "—"}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-xs text-muted-foreground">
                                  first: {conversationById[String(detail.first_conversation_id ?? "")]?.question ?? "—"}
                                </div>
                                <div className="mt-0.5">
                                  {conversation ? (
                                    <Link href={`/admin/activity/questions/${conversation.id}`} className="text-brand hover:underline">
                                      {conversation.question}
                                    </Link>
                                  ) : (
                                    "—"
                                  )}
                                </div>
                              </>
                            )}
                          </TD>
                          <TD className="text-xs">
                            {type === "dead_end" ? (
                              matches.length ? (
                                <>
                                  <Badge tone="danger" dot={false}>
                                    search gap
                                  </Badge>
                                  <div className="mt-0.5 text-muted-foreground">{matches.join(", ")} is on file</div>
                                </>
                              ) : (
                                <>
                                  <Badge tone="neutral" dot={false}>
                                    corpus gap
                                  </Badge>
                                  <div className="mt-0.5 text-muted-foreground">
                                    not found by name or domain — an approximate check, so this is a floor
                                  </div>
                                </>
                              )
                            ) : type === "refusal" ? (
                              <>
                                <Badge tone="neutral" dot={false}>
                                  {refusal?.reason ?? String(detail.reason ?? "")}
                                </Badge>
                                <div className="mt-0.5 text-muted-foreground">on {refusal?.channel ?? s.channel_key ?? "—"}</div>
                              </>
                            ) : (
                              <>
                                <Badge tone="warning" dot={false}>
                                  {String(detail.evidence ?? "")}
                                </Badge>
                                <div className="mt-0.5 text-muted-foreground tabular">
                                  {String(detail.gap_minutes ?? "?")}m later, similarity {String(detail.similarity ?? "?")}
                                  {detail.exact_key_match === false && " — not an exact repeat"}
                                </div>
                              </>
                            )}
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              </TableWrap>
            )}
          </Panel>
        );
      })}

      <Panel
        className="mt-4"
        title="What is deliberately not here"
        description="A named gap is worth more than a column that is always null. Both of these were measured before being dropped, not assumed away."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Signal", "Why it is not captured"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              <TR>
                <TD className="whitespace-nowrap font-medium">abandonment</TD>
                <TD className="text-xs text-muted-foreground">
                  Not observable. Every one of the 751 conversations carries an answer, no trace exists without a
                  conversation row, and there is no session to abandon. Somebody who got a perfect answer and somebody
                  who gave up leave identical records. It becomes observable when 16.E.17 gives a conversation a
                  thread.
                </TD>
              </TR>
              <TR>
                <TD className="whitespace-nowrap font-medium">manual override</TD>
                <TD className="text-xs text-muted-foreground">
                  Nothing produces one. Triage on Answer quality: 0 of 751. Renewal outcomes recorded in the console:
                  0 of 500. And not one of 1,000 audit-log rows touches a conversation, an AI action or a prompt
                  version — every human-actor row is console administration.
                </TD>
              </TR>
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      <p className="mt-8 text-xs text-muted-foreground">
        Written by <code>npm run signal:sweep</code>, defined once in <code>lib/brain/signal-detect.ts</code>, migration
        0119.{" "}
        <Link href="/admin/platform/quality" className="text-brand hover:underline">
          Answer quality
        </Link>{" "}
        answers a different question: whether MIRA is any good.
      </p>
    </>
  );
}
