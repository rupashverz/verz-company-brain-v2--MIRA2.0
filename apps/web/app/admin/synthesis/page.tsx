import { Panel, Callout } from "@/components/ui/panel";
import { PageHeader, SectionHeader, EmptyState } from "@/components/ui/section";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { EXCLUSIONS } from "@/lib/brain/synthesis-select";

export const dynamic = "force-dynamic";

/**
 * TICKET KNOWLEDGE SYNTHESIS — the reader that ships with migration 0124.
 *
 * §13, and the reason this page exists in the same change as the tables: a
 * table nothing reads is the defect this repo keeps finding. `client.money`
 * gated nothing for two days, `model_providers.status` changed nothing, three
 * `channels.config` keys were read by nobody, `laravel_client_id` was called
 * the join key at 0% populated.
 *
 * ── WHAT THIS SCREEN IS FOR ─────────────────────────────────────────────────
 *
 * 16.E.6 proposes turning resolved tickets into knowledge. Measured, the corpus
 * does not support doing that automatically: a third of it is not knowledge at
 * all, three quarters of the remaining SHAPES occur exactly once, and the
 * clustering that finds the rest is coarse enough to produce a 300-ticket
 * bucket whose whole shape is the word "website". Which of the survivors is
 * worth an SOP is a question about how Verz works, and nothing in this database
 * answers it.
 *
 * So this page presents the evidence and asks. It is the gate in front of the
 * expensive half: approval is what authorises the Freshdesk body fetch, and the
 * Freshdesk body fetch is what a synthesis run costs.
 *
 * ── IT IS READ-ONLY TODAY, AND SAYS SO ON SCREEN ────────────────────────────
 *
 * Decisions are recorded by `npm run synthesis:decide`, not by a button here.
 * That is a deliberate limit rather than an unfinished thought: every write in
 * this console goes through `app/api/admin/*`, `evals/admin-authorization.mjs`
 * checks those routes for `requireAdminApi` by walking the directory, and a
 * write path added anywhere else would be a write path that omission-detector
 * cannot see. The route is named in ROADMAP 16.E.6 as the follow-up. A screen
 * that is honestly read-only beats a button whose guard nothing checks.
 */

type RunRow = {
  id: string;
  measured_at: string;
  corpus_rows: number;
  knowledge_documents: number;
  excluded: Record<string, number> | null;
  excluded_total: number;
  kept_rows: number;
  unshaped: number;
  clusters: number;
  singletons: number;
  candidates: number;
  candidate_tickets: number;
  sampled_fetches: number;
  params: Record<string, number> | null;
  selector_version: string;
  notes: string | null;
};

type CandidateRow = {
  id: string;
  shape_key: string;
  label: string;
  ticket_count: number;
  distinct_clients: number;
  distinct_sender_domains: number;
  first_seen: string | null;
  last_seen: string | null;
  sample_freshdesk_ids: string[] | null;
  sample_subjects: string[] | null;
  status: string;
  decision_note: string | null;
  synthesized_document_id: string | null;
  synthesized_at: string | null;
};

type ProgressRow = {
  status: string;
  candidates: number;
  tickets: number;
  sampled_fetches: number;
};

const STATUS_TONE: Record<string, "success" | "danger" | "warning"> = {
  approved: "success",
  rejected: "danger",
  pending: "warning",
};

/** Rows rendered. The COUNTS never come from this list — see below. */
const ROW_CAP = 300;

/** Freshdesk's own rate-limit header, measured by scripts/synthesis-fetch.mjs. */
const FRESHDESK_PER_MINUTE = 40;

const EXCLUSION_WHY = Object.fromEntries(EXCLUSIONS.map((r) => [r.key, r.why]));

const month = (iso: string | null) => (iso ? String(iso).slice(0, 7) : "—");

export default async function SynthesisPage() {
  // Guarded here as well as in the layout: a shared layout is not re-rendered
  // on client-side navigation, so a check that lives only there stops running
  // after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  // A migration is a separate manual step from a deploy (CLAUDE.md, the
  // migrate-before-deploy window), so the page must say "not applied yet"
  // rather than render an error that reads like a bug in the selector.
  const { data: runs, error: runError } = await supabase
    .from("synthesis_runs")
    .select(
      "id, measured_at, corpus_rows, knowledge_documents, excluded, excluded_total, kept_rows, unshaped, " +
        "clusters, singletons, candidates, candidate_tickets, sampled_fetches, params, selector_version, notes"
    )
    .order("measured_at", { ascending: false })
    .limit(1);

  if (runError) {
    const notApplied = /does not exist|could not find the (table|relation)/i.test(runError.message);
    return (
      <>
        <PageHeader
          title="Ticket knowledge synthesis"
          description="Which recurring ticket shapes are worth turning into knowledge, and who says so."
        />
        <EmptyState
          title={notApplied ? "Migration 0124 is not applied yet" : "synthesis_runs could not be read"}
          description={
            notApplied
              ? "The tables ship with this page. Apply supabase/migrations/0124_ticket_synthesis.sql, then run npm run synthesis:seed."
              : runError.message
          }
        />
      </>
    );
  }

  const run = ((runs ?? []) as unknown as RunRow[])[0];

  if (!run) {
    return (
      <>
        <PageHeader
          title="Ticket knowledge synthesis"
          description="Which recurring ticket shapes are worth turning into knowledge, and who says so."
        />
        <EmptyState
          title="No measurement has been taken"
          description="Run npm run synthesis:measure to see the figures, then npm run synthesis:seed to write a run here. Nothing is fetched from Freshdesk and nothing is written to knowledge_documents by either."
        />
      </>
    );
  }

  const { data: candidateData, error: candidateError } = await supabase
    .from("synthesis_candidates")
    .select(
      "id, shape_key, label, ticket_count, distinct_clients, distinct_sender_domains, first_seen, last_seen, " +
        "sample_freshdesk_ids, sample_subjects, status, decision_note, synthesized_document_id, synthesized_at"
    )
    .eq("run_id", run.id)
    .order("ticket_count", { ascending: false })
    .limit(ROW_CAP);
  // PostgREST returns an ERROR, not a partial result, for a bad column name, and
  // an unchecked error reads as "no candidates" — which on this page would say
  // the corpus yields nothing worth synthesising (CLAUDE.md, four bugs in a day).
  if (candidateError) throw new Error(`synthesis_candidates: ${candidateError.message}`);
  const candidates = (candidateData ?? []) as unknown as CandidateRow[];

  // THE COUNTS COME FROM THE VIEW, NOT FROM THE ROWS ABOVE — and that is not
  // fastidiousness, it is the bug this page was written with. The list is capped
  // at ROW_CAP for display; counting statuses from a capped list gives a number
  // that is right until the corpus grows and then quietly wrong, with nothing on
  // screen to say so. `v_synthesis_progress` aggregates in the database over
  // every row, and it is the one place that split is defined, so a second reader
  // cannot come to a different answer about how many are pending.
  const { data: progressData, error: progressError } = await supabase
    .from("v_synthesis_progress")
    .select("status, candidates, tickets, sampled_fetches")
    .eq("run_id", run.id);
  if (progressError) throw new Error(`v_synthesis_progress: ${progressError.message}`);
  const progress = (progressData ?? []) as unknown as ProgressRow[];
  const by = (status: string) => progress.find((p) => p.status === status);
  const pendingCount = by("pending")?.candidates ?? 0;
  const approvedCount = by("approved")?.candidates ?? 0;
  const rejectedCount = by("rejected")?.candidates ?? 0;
  const approvedFetches = by("approved")?.sampled_fetches ?? 0;

  const excluded = run.excluded ?? {};
  const sampleCap = run.params?.sampleCap ?? 12;

  return (
    <>
      <PageHeader
        title="Ticket knowledge synthesis"
        description={`16.E.6. Measured ${new Date(run.measured_at).toISOString().slice(0, 16).replace("T", " ")} UTC by selector ${run.selector_version}. Every figure here is re-derivable with npm run synthesis:measure.`}
      />

      <StatRow>
        <Stat
          value={run.corpus_rows.toLocaleString()}
          label="resolved human tickets"
          note={`v_ticket_corpus, never tickets directly — the view is source_class = 'human' AND resolved_at is not null (0089). The roadmap item says 17,950; that was 2026-08-21.`}
        />
        <Stat
          value={run.candidates}
          secondary={`/ ${run.clusters.toLocaleString()} shapes`}
          label="candidate shapes"
          tone="warning"
          note={`${run.singletons.toLocaleString()} shapes occur exactly once. A thing that happened once is a story, not a procedure — it cannot be the source of a document that claims to describe how something is handled.`}
        />
        <Stat
          value={run.knowledge_documents}
          label="knowledge documents today"
          note="15 SOPs ingested from the Lark Wiki plus the price sheet. This is the number 16.E.6 is measured against, and it has not moved."
        />
        <Stat
          value={pendingCount}
          secondary={`/ ${run.candidates}`}
          label="awaiting a decision"
          tone={pendingCount ? "danger" : "success"}
          note="Nothing is fetched or written until a human approves. Approval is the gate in front of the expensive half, not a formality after it."
        />
      </StatRow>

      <Callout tone="warning" className="mt-4">
        <strong>This screen is read-only.</strong> Record a decision with{" "}
        <code>npm run synthesis:decide -- --shape &quot;…&quot; --approve</code>. Every write in this console goes through{" "}
        <code>app/api/admin/*</code> so that <code>eval:admin-auth</code> can find it by walking the directory; a button
        here would need that route, and it is listed in the roadmap as the follow-up rather than bolted on somewhere the
        omission check cannot see.
      </Callout>

      <Panel
        className="mt-4"
        title="What was removed before clustering"
        count={`${run.excluded_total.toLocaleString()} of ${run.corpus_rows.toLocaleString()}`}
        description="16.0.7 classified machine mail by subject shape against eleven named phrases. These are the two families that leaves behind: automated mail whose shape is not on that list, and real mail from real people that is transactional rather than instructive. First matching rule wins, so the counts partition the corpus."
      >
        <TableWrap className="max-w-4xl">
          <Table>
            <THead>
              <tr>
                {["Rule", "Tickets", "Why it is not knowledge"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {EXCLUSIONS.filter((r) => (excluded[r.key] ?? 0) > 0).map((r) => (
                <TR key={r.key}>
                  <TD className="font-mono text-xs">{r.key}</TD>
                  <TD className="tabular-nums">{(excluded[r.key] ?? 0).toLocaleString()}</TD>
                  <TD className="text-muted-foreground">{EXCLUSION_WHY[r.key]}</TD>
                </TR>
              ))}
              <TR>
                <TD className="font-semibold">remaining</TD>
                <TD className="tabular-nums font-semibold">{run.kept_rows.toLocaleString()}</TD>
                <TD className="text-muted-foreground">
                  Of which {run.unshaped.toLocaleString()} left no token above the frequency cutoff, so they have no
                  shape to cluster on. Counted separately rather than folded into the exclusions — they were never
                  rejected.
                </TD>
              </TR>
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      <Panel
        className="mt-4"
        title="What a full pass would cost"
        description="tickets carries no body text by design (0049: summaries, never payloads), so every body is a live Freshdesk call. The tenant's own rate-limit header reports 40 requests per minute."
      >
        <StatRow>
          <Stat
            value={run.sampled_fetches.toLocaleString()}
            label="bodies, all candidates"
            note={`At ${sampleCap} sampled bodies per shape, spread across the shape's date range. Roughly ${Math.ceil(run.sampled_fetches / FRESHDESK_PER_MINUTE)} minutes of throttled fetching.`}
          />
          <Stat
            value={approvedFetches.toLocaleString()}
            label="bodies, approved only"
            tone={approvedFetches ? "success" : "neutral"}
            note={`What the next run would actually pull: ${approvedCount} approved shape(s), about ${Math.ceil(approvedFetches / FRESHDESK_PER_MINUTE)} minutes.`}
          />
          <Stat
            value={run.corpus_rows.toLocaleString()}
            label="bodies, if it fetched everything"
            tone="danger"
            note={`The plan the item's headline number invites — ${Math.ceil(run.corpus_rows / FRESHDESK_PER_MINUTE / 60)} hours of throttling for a corpus three quarters of whose shapes occur once. This is why the unit of synthesis is a shape and not a ticket.`}
          />
        </StatRow>
      </Panel>

      <SectionHeader
        className="mt-6"
        title="Candidates"
        description={`Shapes recurring at least ${run.params?.minSize ?? 5} times across at least ${run.params?.minParties ?? 3} distinct parties, carrying at least ${run.params?.minTokens ?? 2} shared tokens. Both breadth numbers are shown because client_id is null on 45% of the corpus: a shape spanning twenty organisations can honestly report 0 clients and 20 sender domains.`}
      />

      {run.candidates === 0 ? (
        <EmptyState
          title="This run produced no candidates"
          description="Zero is not a pass. Either the thresholds in lib/brain/synthesis-select.ts are too strict for this corpus, or the seeder wrote a run without its candidates — check npm run synthesis:measure first."
        />
      ) : (
        <Panel
          count={candidates.length < run.candidates ? `${candidates.length} of ${run.candidates}` : run.candidates}
          title="By size"
          description={`Sample subjects are the real ticket subjects a synthesis pass would read, not a paraphrase. The list is capped at ${ROW_CAP} rows; the counts above come from v_synthesis_progress, which aggregates over all of them.`}
        >
          <TableWrap>
            <Table>
              <THead>
                <tr>
                  {["Shape", "Tickets", "Clients", "Sender domains", "Span", "Bodies", "Status"].map((h) => (
                    <TH key={h}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>
                {candidates.map((c) => (
                  <TR key={c.id}>
                    <TD>
                      <div className="font-medium">{c.label}</div>
                      <div className="font-mono text-xs text-muted-foreground">{c.shape_key}</div>
                      {c.sample_subjects?.length ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {c.sample_subjects.slice(0, 2).join(" · ")}
                        </div>
                      ) : null}
                    </TD>
                    <TD className="tabular-nums">{c.ticket_count}</TD>
                    <TD className="tabular-nums">{c.distinct_clients}</TD>
                    <TD className="tabular-nums">{c.distinct_sender_domains}</TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground">
                      {month(c.first_seen)} → {month(c.last_seen)}
                    </TD>
                    <TD className="tabular-nums">{c.sample_freshdesk_ids?.length ?? 0}</TD>
                    <TD>
                      <Badge tone={STATUS_TONE[c.status] ?? "neutral"}>{c.status}</Badge>
                      {c.synthesized_document_id ? (
                        <div className="mt-1">
                          <Badge tone="success">synthesized {month(c.synthesized_at)}</Badge>
                        </div>
                      ) : c.status === "approved" ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          not yet written — <code>npm run synthesis:write</code>
                        </div>
                      ) : null}
                      {c.decision_note ? (
                        <div className="mt-1 text-xs text-muted-foreground">{c.decision_note}</div>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      )}

      <Panel
        className="mt-4"
        title="The flow, and what is still not built"
        description="Stated on the screen rather than left as a gap somebody discovers, the same reason the Export page says why there is no CSV import. Updated for 16.E.6/16.E.7 (migration 0139) — this panel used to say the writer below did not exist yet."
      >
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
          <li>
            <strong className="text-foreground">Three CLI steps, in order, none of them a button here.</strong>{" "}
            <code>npm run synthesis:decide -- --shape &quot;…&quot; --approve</code> records a human decision on one
            shape.{" "}
            <code>npm run synthesis:write -- --shape &quot;…&quot;</code> (or <code>--all-approved</code>) then fetches that
            shape&apos;s sampled Freshdesk bodies, redacts, scans, and writes one <code>knowledge_documents</code> row —
            reusing that table, not a separate <code>synthesis_documents</code> one. Decisions stay CLI-only so{" "}
            <code>eval:admin-auth</code>&apos;s directory walk over <code>app/api/admin/*</code> keeps finding every
            write path there is.
          </li>
          <li>
            <strong className="text-foreground">The write is mechanical, not model-authored.</strong> The default
            document is the cluster&apos;s own numbers plus the real sampled ticket bodies, redacted and excerpted —
            no LLM call. Money is refused rather than redacted-and-shipped (
            <code>redactForWrite()</code> throws if a figure survives), then the same secret/NRIC scanner the Lark Wiki
            sync uses runs over the result. <code>--draft-file</code> is the extension point for model-written prose
            later, without touching the safety pipeline.
          </li>
          <li>
            <strong className="text-foreground">A written document is not visible to MIRA yet, and is not
            company-wide.</strong> Every row lands <code>department_key = &apos;maintenance&apos;</code>,{" "}
            <code>shared_at = null</code> — readable by Maintenance&apos;s 8 members in the console, and not reachable
            through <code>search_knowledge()</code> at all today, because none of its three callers pass an employee
            id yet. Publishing company-wide is a separate human act on <code>/admin/knowledge</code> (16.F.3), not
            something either script does.
          </li>
          <li>
            <strong className="text-foreground">
              {rejectedCount} shape(s) rejected, {approvedCount} approved so far.
            </strong>{" "}
            Approval is not a formality: it is what authorises the fetch. The Status column above shows, per shape,
            whether an approval has actually been turned into a document yet — those are two different facts, and
            folding them into one column would hide which approved shapes are still waiting on a write.
          </li>
        </ul>
      </Panel>
    </>
  );
}
