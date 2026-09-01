import Link from "next/link";
import { GraduationCap, Inbox } from "lucide-react";
import { Panel, Callout } from "@/components/ui/panel";
import { PageHeader, SectionHeader, EmptyState } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
// Imported HERE, on the server, and handed to the client component as a prop.
// See the import note in review-queue.tsx: teaching.ts reaches node:crypto, so
// it cannot be in the client bundle. One list, still defined in one place.
import { DESTINATIONS } from "@/lib/brain/teaching";
import { ReviewActions } from "./review-queue";

export const dynamic = "force-dynamic";

/**
 * THE HUMAN HALF OF THE LEARNING LOOP — 16.F.53.
 *
 * Rupash, 2026-09-01: *"so that we can actualy make use of it and system can
 * self learn ... manual approval by the admin so that next time can give
 * better reply."*
 *
 * ── WHAT WAS ACTUALLY MISSING ───────────────────────────────────────────────
 *
 * Not the capture, and not the write. 16.E.9 built five destination handlers,
 * 16.F.39 wired the Lark downvote to `proposeCorrection`, and
 * `/api/admin/teaching` has accepted `applyCorrectionId` since that same
 * change. **Nothing under `app/admin/` had ever rendered
 * `teaching_corrections`** — grepped before this file was written, zero hits
 * outside the API route and the Lark webhook. So a proposal landed in a table
 * with no screen, no queue and no button, and the loop terminated one step
 * before the only step that was ever meant to be human.
 *
 * That is this repo's most-repeated defect wearing new clothes: `client.money`
 * gated nothing, `model_providers.status` changed nothing, three
 * `channels.config` keys were read by nobody. A feature with no caller.
 *
 * ── THE COUNTS COME FROM COUNT QUERIES, NOT FROM THE RENDERED LIST ──────────
 *
 * `QUEUE_CAP` bounds what is drawn. Deriving "12 waiting" from a capped array
 * would silently report the cap as the truth the moment the queue outgrew it.
 *
 * ── WHY THE RATING NUMBERS SIT ON THIS PAGE ─────────────────────────────────
 *
 * Because a review queue fed by one downvote a month is a screen nobody opens,
 * and the reason it is empty is invisible from inside it. The ratings figure is
 * the actual constraint on this loop, so it belongs where somebody is looking
 * at the consequence.
 */

const QUEUE_CAP = 50;
const DECIDED_CAP = 25;

type CorrectionRow = {
  id: string;
  conversation_id: string | null;
  original_question: string | null;
  original_answer: string | null;
  correction_text: string;
  destination: string;
  corrected_by_employee_id: string | null;
  corrected_by_hint: string | null;
  channel_key: string | null;
  corrected_at: string;
  status: string;
  result_table: string | null;
  result_id: string | null;
  result_detail: Record<string, unknown> | null;
  processed_at: string | null;
};

const STATUS_TONE: Record<string, "success" | "danger" | "warning"> = {
  written: "success",
  rejected: "danger",
  queued: "warning",
};

const when = (iso: string | null) => (iso ? String(iso).slice(0, 16).replace("T", " ") : "—");

const excerpt = (s: string | null, n = 240) => (!s ? "—" : s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

// ONE STRING LITERAL, NOT A CONCATENATION. `+` widens the type to `string`
// and PostgREST's row inference gives up, which surfaces as a cast error rather
// than as anything to do with the columns. Kept literal so the rows stay typed.
const COLUMNS =
  "id, conversation_id, original_question, original_answer, correction_text, destination, corrected_by_employee_id, corrected_by_hint, channel_key, corrected_at, status, result_table, result_id, result_detail, processed_at";

export default async function TeachingPage() {
  // Guarded here as well as in the layout: a shared layout is not re-rendered
  // on client-side navigation, so a check living only there stops running after
  // the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  // A migration is a manual step separate from a deploy (CLAUDE.md, the
  // migrate-before-deploy window), so an absent table must read as "not applied
  // yet" rather than as a bug in this screen.
  const { data: queuedRaw, error: queueError } = await supabase
    .from("teaching_corrections")
    .select(COLUMNS)
    .eq("status", "queued")
    .order("corrected_at", { ascending: false })
    .limit(QUEUE_CAP);

  if (queueError) {
    return (
      <>
        <PageHeader title="Teaching" description="Corrections proposed by staff, waiting for a decision." />
        <Callout tone="danger">
          Could not read <code>teaching_corrections</code>: {queueError.message}. If migration 0141 has not
          been applied to this database yet, apply it and reload.
        </Callout>
      </>
    );
  }

  const queued = (queuedRaw ?? []) as CorrectionRow[];

  const { data: decidedRaw } = await supabase
    .from("teaching_corrections")
    .select(COLUMNS)
    .neq("status", "queued")
    .order("processed_at", { ascending: false })
    .limit(DECIDED_CAP);
  const decided = (decidedRaw ?? []) as CorrectionRow[];

  // COUNTED, never derived from the capped arrays above.
  const countOf = async (status: string) =>
    (await supabase.from("teaching_corrections").select("id", { count: "exact", head: true }).eq("status", status))
      .count ?? 0;
  const [queuedCount, writtenCount, rejectedCount] = await Promise.all([
    countOf("queued"),
    countOf("written"),
    countOf("rejected"),
  ]);

  // Rating context. `head: true` so this costs a count and not 3,205 rows.
  const ratingCount = async (v: number) =>
    (await supabase.from("ai_conversations").select("id", { count: "exact", head: true }).eq("rating", v)).count ?? 0;
  const [thumbsUp, thumbsDown] = await Promise.all([ratingCount(1), ratingCount(-1)]);
  const { count: answered } = await supabase.from("ai_conversations").select("id", { count: "exact", head: true });

  // WHICH ENTITY A `memory` WRITE WOULD ATTACH TO, resolved the same STRUCTURAL
  // way `pickMemoryEntity` does — `ai_conversations.client_id`, never parsed out
  // of the correction text. Read here only so the screen can say in advance that
  // memory has nothing to attach to, rather than letting the reviewer press
  // Approve and receive a refusal.
  const conversationIds = [...new Set(queued.map((c) => c.conversation_id).filter(Boolean))] as string[];
  const clientByConversation = new Map<string, { id: string; name: string | null }>();
  if (conversationIds.length) {
    const { data: convos } = await supabase.from("ai_conversations").select("id, client_id").in("id", conversationIds);
    const clientIds = [...new Set((convos ?? []).map((c) => c.client_id).filter(Boolean))] as string[];
    const names = new Map<string, string | null>();
    if (clientIds.length) {
      const { data: clients } = await supabase.from("clients").select("id, name").in("id", clientIds);
      for (const c of clients ?? []) names.set(c.id as string, (c.name as string) ?? null);
    }
    for (const c of convos ?? []) {
      if (c.client_id) {
        clientByConversation.set(c.id as string, {
          id: c.client_id as string,
          name: names.get(c.client_id as string) ?? null,
        });
      }
    }
  }

  const employeeIds = [
    ...new Set([...queued, ...decided].map((c) => c.corrected_by_employee_id).filter(Boolean)),
  ] as string[];
  const employeeName = new Map<string, string>();
  if (employeeIds.length) {
    const { data: emps } = await supabase.from("employees").select("id, full_name").in("id", employeeIds);
    for (const e of emps ?? []) employeeName.set(e.id as string, (e.full_name as string) ?? "—");
  }
  const who = (c: CorrectionRow) =>
    (c.corrected_by_employee_id ? employeeName.get(c.corrected_by_employee_id) : null) ??
    c.corrected_by_hint ??
    "unattributed";

  return (
    <>
      <PageHeader
        title="Teaching"
        description="What staff said MIRA got wrong, waiting for a decision. Nothing here changes an answer until somebody approves it."
      />

      <StatRow>
        <Stat value={queuedCount} label="Waiting for review" tone={queuedCount > 0 ? "warning" : "neutral"} />
        <Stat value={writtenCount} label="Applied" tone="success" />
        <Stat value={rejectedCount} label="Declined" />
        <Stat
          value={thumbsDown}
          label="Downvotes"
          secondary={`/ ${(answered ?? 0).toLocaleString()} answers`}
          note={`${thumbsUp} marked helpful`}
        />
      </StatRow>

      <Callout tone="neutral">
        A correction reaches this queue only when somebody presses the downvote in Lark <em>and then says
        what was wrong</em> in the same thread, within 30 minutes. The downvote on its own teaches nothing;
        it arms the window. Approving one filed as <strong>memory</strong> makes it a stored fact injected
        into every later answer about that client, which is why nothing is written automatically.
      </Callout>

      <div className="mt-5">
        <SectionHeader title="Waiting for review" />
        <Panel count={queuedCount} description="Approve to write it where MIRA reads from. Decline to clear it with a reason.">
          {queued.length === 0 ? (
            <EmptyState
              icon={<Inbox className="size-4" />}
              title="Nothing waiting"
              description="No corrections have been proposed yet. If this stays empty, the constraint is upstream of this screen: people are not being asked often enough, or are not replying after a downvote."
              tone="success"
            />
          ) : (
            <div className="flex flex-col divide-y">
              {queued.map((c) => {
                const anchored = c.conversation_id ? clientByConversation.get(c.conversation_id) : undefined;
                return (
                  <div key={c.id} className="flex flex-wrap items-start justify-between gap-4 py-4 first:pt-0">
                    <div className="min-w-0 max-w-3xl space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        <span>{when(c.corrected_at)}</span>
                        <span>·</span>
                        <span>{who(c)}</span>
                        {c.channel_key ? (
                          <>
                            <span>·</span>
                            <span>{c.channel_key}</span>
                          </>
                        ) : null}
                        {anchored ? (
                          <Badge tone="neutral" dot={false}>
                            {anchored.name ?? anchored.id}
                          </Badge>
                        ) : (
                          <Badge tone="warning" dot={false}>
                            no client anchored
                          </Badge>
                        )}
                      </div>

                      {c.original_question ? (
                        <p className="text-[13px] leading-relaxed">
                          <span className="text-muted-foreground">Asked: </span>
                          {excerpt(c.original_question, 200)}
                        </p>
                      ) : null}
                      {c.original_answer ? (
                        <p className="text-[12px] leading-relaxed text-muted-foreground">
                          <span>MIRA said: </span>
                          {excerpt(c.original_answer)}
                        </p>
                      ) : null}
                      <p className="rounded-md border bg-muted/40 p-2 text-[13px] leading-relaxed">
                        <span className="text-muted-foreground">Should have been: </span>
                        {c.correction_text}
                      </p>
                      {c.conversation_id ? (
                        <Link
                          href={`/admin/activity/questions/${c.conversation_id}`}
                          className="text-[11px] text-muted-foreground underline underline-offset-2"
                        >
                          Open the original answer
                        </Link>
                      ) : null}
                    </div>

                    <ReviewActions
                      id={c.id}
                      proposedDestination={c.destination}
                      destinations={DESTINATIONS}
                      memoryWillResolve={Boolean(anchored)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      <div className="mt-5">
        <SectionHeader title="Already decided" />
        <Panel description="The last 25 decisions, newest first. A declined row keeps its reason, so the same complaint can be recognised when it comes back.">
          {decided.length === 0 ? (
            <EmptyState
              icon={<GraduationCap className="size-4" />}
              title="No decisions yet"
              description="Nothing has been approved or declined."
            />
          ) : (
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>Decided</TH>
                    <TH>Correction</TH>
                    <TH>Destination</TH>
                    <TH>Outcome</TH>
                    <TH>By</TH>
                  </TR>
                </THead>
                <TBody>
                  {decided.map((c) => {
                    const detail = c.result_detail ?? {};
                    const reason =
                      (detail.reason as string | undefined) ??
                      (detail.superseded_by ? "applied by an administrator" : null);
                    return (
                      <TR key={c.id}>
                        <TD className="whitespace-nowrap text-[12px] text-muted-foreground">{when(c.processed_at)}</TD>
                        <TD className="max-w-[420px] text-[12px] leading-relaxed">{excerpt(c.correction_text, 160)}</TD>
                        <TD className="text-[12px]">{c.destination.replace(/_/g, " ")}</TD>
                        <TD>
                          <div className="flex flex-col gap-1">
                            <Badge tone={STATUS_TONE[c.status] ?? "neutral"} dot={false}>
                              {c.status}
                            </Badge>
                            {reason ? (
                              <span className="max-w-[220px] text-[11px] leading-relaxed text-muted-foreground">
                                {reason}
                              </span>
                            ) : null}
                            {c.result_table ? (
                              <span className="text-[11px] text-muted-foreground">to {c.result_table}</span>
                            ) : null}
                          </div>
                        </TD>
                        <TD className="text-[12px] text-muted-foreground">{who(c)}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </TableWrap>
          )}
        </Panel>
      </div>
    </>
  );
}
