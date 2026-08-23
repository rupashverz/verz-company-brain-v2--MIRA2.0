import Link from "next/link";
import { AlertTriangle, CalendarClock, CircleSlash, Inbox } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { Panel, Callout } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { Stat, StatRow } from "@/components/ui/stat";
import { PageHeader, SectionHeader, EmptyState } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { readListState, ListFilters, Pager } from "@/lib/admin/list-controls";
import { whenDate } from "@/lib/ui";
import {
  STATE_ORDER,
  STATE_LABEL,
  STATE_TONE,
  OUTCOME_ORDER,
  OUTCOME_LABEL,
  OUTCOME_MEANING,
  OUTCOME_TONE,
  type QueueState,
  type RenewalOutcome,
} from "@/lib/brain/renewal-vocabulary";

export const dynamic = "force-dynamic";

/**
 * RENEWALS — what is due, who has it, and how the last one actually ended.
 *
 * ROADMAP 16.A.10, migration 0112. §13: the table ships with its reader, and
 * this is it. `scripts/renewal-report.mjs` prints the same figures without a
 * browser; both read `v_renewal_queue` rather than the table, so the fold from
 * (`status`, `source_removed_at`) to one `queue_state` has exactly one
 * definition — 0067's lesson that the read paths are the dangerous half of a
 * soft delete.
 *
 * THE ITEM THIS SCREEN CAME FROM WAS WRONG, AND THE CORRECTION IS VISIBLE HERE.
 * 16.A.10 said nothing records whether anyone acted on a renewal. Measured:
 * `service_lines.renew_note` carries 2,707 outcomes over eighteen words, and
 * exactly ONE of the 113 lines that lapsed in the last 90 days has no note.
 * What is missing is structure, not recording — so this screen shows the note
 * verbatim beside every row rather than replacing it, and the "Lark says"
 * column is the evidence the queue was built from.
 *
 * THE ONE THING IT REFUSES TO DO. A cycle is never closed because its line's
 * expiry moved. That is strong evidence somebody renewed, and it is shown as
 * its own panel for a person to act on — but harvesting it would mean inferring
 * the outcome from the value that moved BECAUSE of the outcome, which is the
 * circular reasoning 0112 exists to replace. 16.E.10 learns from observations,
 * not from that.
 */

interface QueueRow {
  id: string;
  due_on: string;
  days_until_due: number | null;
  client_id: string | null;
  client_name: string | null;
  domain: string | null;
  line_type: string;
  description: string | null;
  provider: string | null;
  line_expires_at: string | null;
  status: string;
  outcome: RenewalOutcome | null;
  outcome_at: string | null;
  outcome_recorded_at: string | null;
  outcome_source: string | null;
  kept: boolean | null;
  source_note: string | null;
  source_removed_at: string | null;
  owner_name: string | null;
  queue_state: QueueState;
}

const VIEW_COLUMNS =
  "id, due_on, days_until_due, client_id, client_name, domain, line_type, description, " +
  "provider, line_expires_at, status, outcome, outcome_at, outcome_recorded_at, " +
  "outcome_source, kept, source_note, source_removed_at, owner_name, queue_state";

export default async function RenewalsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  // Guarded here as well as in the layout: a shared layout is not re-rendered
  // on client-side navigation, so a check that lives only there stops running
  // after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { perPage: 25 });
  const oneOf = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const wanted = oneOf(searchParams.state);

  const { data, error } = await supabase.from("v_renewal_queue").select(VIEW_COLUMNS);

  // THE MIGRATE-BEFORE-DEPLOY WINDOW, handled rather than crashed through.
  // CLAUDE.md: `supabase db push` is manual and Vercel ships a minute or two
  // later, so there is always a gap where the code is newer than the schema.
  // A page that throws in that gap reads as a broken console; a page that says
  // which migration is outstanding reads as a page waiting for one.
  if (error) {
    const missing =
      error.code === "42P01" ||
      error.code === "PGRST205" ||
      /does not exist|could not find the (table|relation)/i.test(error.message ?? "");
    return (
      <>
        <PageHeader
          title="Renewals"
          description="One row per renewal cycle: what is due, where the conversation stands, and how it ended."
        />
        <Callout tone={missing ? "warning" : "danger"} icon={<AlertTriangle className="size-4" />}>
          {missing ? (
            <>
              <strong>Migration 0112 has not been applied yet.</strong> `renewal_queue` and
              `v_renewal_queue` do not exist in this project, so there is nothing to show. Apply{" "}
              <code>supabase/migrations/0112_renewal_queue.sql</code>, then run{" "}
              <code>node scripts/renewal-seed.mjs --apply</code>.
            </>
          ) : (
            <>
              <strong>The queue could not be read.</strong> {error.message}
            </>
          )}
        </Callout>
      </>
    );
  }

  const rows = (data ?? []) as unknown as QueueRow[];

  // ---- the figures, all with their denominators (16.A.9's rule) ----
  const byState = new Map<QueueState, number>(STATE_ORDER.map((s) => [s, 0]));
  const byOutcome = new Map<RenewalOutcome, number>(OUTCOME_ORDER.map((o) => [o, 0]));
  for (const r of rows) {
    byState.set(r.queue_state, (byState.get(r.queue_state) ?? 0) + 1);
    if (r.outcome) byOutcome.set(r.outcome, (byOutcome.get(r.outcome) ?? 0) + 1);
  }

  const decidedRows = rows.filter((r) => r.kept !== null);
  const kept = decidedRows.filter((r) => r.kept === true).length;
  const decided = decidedRows.length;
  const undated = decidedRows.filter((r) => !r.outcome_at).length;

  const working = rows.filter(
    (r) => r.queue_state !== "closed" && r.queue_state !== "source_removed"
  );
  const overdue = working.filter((r) => (r.days_until_due ?? 0) < 0);
  // Evidence a renewal happened that nobody recorded. Shown, never harvested.
  const movedOn = working.filter(
    (r) => r.line_expires_at && r.due_on && r.line_expires_at > r.due_on
  );

  const filtered = (wanted ? rows.filter((r) => r.queue_state === wanted) : working).sort((a, b) =>
    a.due_on.localeCompare(b.due_on)
  );
  const pages = Math.max(1, Math.ceil(filtered.length / state.perPage));
  const page = Math.min(state.page, pages);
  const visible = filtered.slice((page - 1) * state.perPage, page * state.perPage);

  return (
    <>
      <PageHeader
        title="Renewals"
        description="One row per renewal CYCLE, not per line — a line renews every year, so the line is not the unit of work. Verz already records how renewals end, in Lark's renew_note; this gives those words a cycle, a date and an owner."
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={<Inbox className="size-4" />}
          title="The queue is empty"
          description="Nothing has been opened yet. `node scripts/renewal-seed.mjs --apply` opens a cycle for every live line expiring in the window and classifies whatever Lark already says about it. An empty queue proves nothing either way — it is not the same as nothing needing attention."
        />
      ) : (
        <>
          <StatRow>
            <Stat
              value={working.length}
              secondary={`/ ${rows.length}`}
              label="cycles still outstanding"
              tone={working.length ? "neutral" : "success"}
              note="Open, awaiting the client, or blocked. The rest are either closed with an outcome or no longer in the Lark Base."
            />
            <Stat
              value={overdue.length}
              label="outstanding and already past due"
              tone={overdue.length ? "warning" : "success"}
              note="The expiry date has passed and no outcome has been recorded. Not the same as lapsed — lapsed is an observation somebody made."
            />
            <Stat
              value={byState.get("awaiting_client") ?? 0}
              label="waiting on the client"
              note="We asked and they have not answered. Silence is not a decision, which is why it is a status and never an outcome."
            />
            <Stat
              value={decided ? `${((kept / decided) * 100).toFixed(0)}%` : "—"}
              secondary={decided ? `${kept} / ${decided}` : undefined}
              label="kept, of cycles actually decided"
              tone={decided ? "neutral" : "warning"}
              note={
                decided
                  ? `The denominator is the ${decided} cycles with an observed outcome, never all ${rows.length}. A retention rate over rows nobody has looked at yet is the defect 16.A.9 is about.`
                  : "No outcome has been observed yet, so there is no rate to quote. NOT the same as 0%."
              }
            />
            <Stat
              value={undated}
              secondary={decided ? `/ ${decided}` : undefined}
              label="outcomes with no date"
              tone={undated ? "warning" : "neutral"}
              note="Read off a Lark note, which carries no date — and service_lines.last_purchased_at is empty on all 6,219 rows. An honest blank rather than a date borrowed from an expiry that moved."
            />
            <Stat
              value={byState.get("source_removed") ?? 0}
              label="lines removed from the Lark Base"
              note="Their queue rows keep the status they had and are given no outcome: a record vanishing is not an observation. If the record comes back the row resumes where it was."
            />
          </StatRow>

          {movedOn.length > 0 && (
            <Callout tone="warning" className="mt-4" icon={<CalendarClock className="size-4" />}>
              <strong>
                {movedOn.length} outstanding {movedOn.length === 1 ? "cycle has" : "cycles have"} a
                line whose expiry has since moved forward.
              </strong>{" "}
              Somebody almost certainly renewed and did not record it. Shown here rather than closed
              automatically — inferring the outcome from the expiry that moved because of the
              outcome is the circular evidence this queue exists to replace.
            </Callout>
          )}

          <SectionHeader
            title="Outcomes recorded"
            description="Ground truth for 16.E.10: what actually happened, as an observation, with who said so. Eight outcomes folded from the eighteen words staff type into Lark — the collapse is deliberate and the original text is kept on every row."
          />
          <Panel
            title="What happened"
            count={decided}
            description="Renewed, upgraded and downgraded all count as kept. Declined, lapsed and left are kept apart on purpose: a client who told us no, a renewal nobody chased, and a client who moved to a competitor support three different next actions."
            bodyClassName="p-0"
          >
            {decided === 0 ? (
              <div className="p-3">
                <EmptyState
                  icon={<CircleSlash className="size-4" />}
                  title="No outcome has been observed yet"
                  description="Not exercised — which is a real state and not a pass. Until a cycle closes there is nothing for outcome learning to read."
                />
              </div>
            ) : (
              <TableWrap flush>
                <Table>
                  <THead>
                    <tr>
                      <TH>Outcome</TH>
                      <TH className="text-right">Cycles</TH>
                      <TH>Kept?</TH>
                      <TH>What it means</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {OUTCOME_ORDER.filter((o) => (byOutcome.get(o) ?? 0) > 0).map((o) => (
                      <TR key={o}>
                        <TD>
                          <Badge tone={OUTCOME_TONE[o]}>{OUTCOME_LABEL[o]}</Badge>
                        </TD>
                        <TD className="text-right tabular">{byOutcome.get(o)}</TD>
                        <TD className="text-xs text-muted-foreground">
                          {o.startsWith("renewed") ? "kept" : "lost"}
                        </TD>
                        <TD className="text-xs text-muted-foreground">{OUTCOME_MEANING[o]}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>
            )}
          </Panel>

          <SectionHeader
            title="The queue"
            description="Ordered by due date. “Lark says” is the note the row was classified from, verbatim — the evidence, not a summary of it. With no filter selected this lists the outstanding cycles only; selecting a state again clears it."
          />
          <Panel
            title={wanted ? (STATE_LABEL[wanted as QueueState] ?? wanted) : "Outstanding"}
            count={filtered.length}
            description="A cycle is (line, due date). The same line appears again next year as a different row, which is the whole point: renew_note has no cycle, so a line marked renewed and due again in twelve days cannot be told apart from one that is handled."
            toolbar={
              <ListFilters
                basePath="/admin/renewals"
                state={state}
                extra={wanted ? { state: wanted } : {}}
                groups={[
                  {
                    key: "state",
                    label: "State",
                    options: STATE_ORDER.map((s) => ({
                      value: s,
                      label: STATE_LABEL[s],
                      count: byState.get(s) ?? 0,
                    })),
                  },
                ]}
              />
            }
            bodyClassName="p-3"
          >
            {visible.length === 0 ? (
              <EmptyState
                tone="success"
                title="Nothing in this state"
                description="Which is an answer, not a blank."
              />
            ) : (
              <>
                <TableWrap flush>
                  <Table>
                    <THead>
                      <tr>
                        <TH>Due</TH>
                        <TH className="text-right">Days</TH>
                        <TH>Client</TH>
                        <TH>Domain</TH>
                        <TH>Type</TH>
                        <TH>State</TH>
                        <TH>Lark says</TH>
                        <TH>Owner</TH>
                      </tr>
                    </THead>
                    <TBody>
                      {visible.map((r) => (
                        <TR key={r.id}>
                          <TD className="whitespace-nowrap tabular">{whenDate(r.due_on)}</TD>
                          <TD
                            className={
                              (r.days_until_due ?? 0) < 0
                                ? "text-right tabular text-danger"
                                : "text-right tabular text-muted-foreground"
                            }
                          >
                            {r.days_until_due ?? "—"}
                          </TD>
                          <TD className="max-w-[16rem] truncate">
                            {r.client_id ? (
                              <Link
                                href={`/admin/clients/${r.client_id}`}
                                className="text-brand hover:underline"
                              >
                                {r.client_name ?? "—"}
                              </Link>
                            ) : (
                              (r.client_name ?? "—")
                            )}
                          </TD>
                          <TD className="max-w-[14rem] truncate text-muted-foreground">
                            {r.domain ?? "—"}
                          </TD>
                          <TD className="text-muted-foreground">{r.line_type}</TD>
                          <TD>
                            <Badge tone={STATE_TONE[r.queue_state]}>
                              {STATE_LABEL[r.queue_state]}
                            </Badge>
                          </TD>
                          <TD className="max-w-[12rem] truncate text-muted-foreground">
                            {r.source_note ?? "—"}
                          </TD>
                          <TD className="text-muted-foreground">{r.owner_name ?? "—"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
                <Pager
                  basePath="/admin/renewals"
                  // The CLAMPED page, not the requested one. Asking for page 9
                  // of a two-page filter must not render "page 9 of 2" beneath
                  // rows that are actually page 2 — a wrong answer that looks
                  // exactly like a right one.
                  state={{ ...state, page }}
                  total={filtered.length}
                  extra={wanted ? { state: wanted } : undefined}
                />
              </>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
