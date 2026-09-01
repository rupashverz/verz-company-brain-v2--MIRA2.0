import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, SectionHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

export const dynamic = "force-dynamic";

/**
 * ── 16.B.21.9 — WHAT ERASURE DOES NOT REACH ────────────────────────────────
 *
 * The item, in its own words: *"Say plainly, where a person can read it, what
 * this does NOT reach ... a PDPA response that says 'erased' while the record
 * is still in the CRM is a false statement."*
 *
 * The suppression list (0169/0170) and the subject export (16.B.21.7) are both
 * real and both work. Neither of them is a deletion, and the gap between what
 * they do and what the word "erased" means to the person receiving the reply is
 * the entire risk. `scripts/subject-export.mjs` already prints its own coverage
 * statement into the file it writes — the person who needs it most is the one
 * drafting the reply, and they are in the console, not at a terminal.
 *
 * ── EVERY ROW HERE IS DERIVED WHERE IT CAN BE ──────────────────────────────
 *
 * The counts come from the database on each load. A page like this rots the
 * moment it becomes a paragraph somebody wrote once: the honest failure is a
 * number that is visibly stale, not a sentence that quietly became untrue.
 * Where a fact cannot be measured from here — what Laravel still holds, what
 * is in a published backup — the row says so IN THE COLUMN rather than being
 * left out, because an omitted limitation reads as no limitation.
 *
 * ── IT IS A READ-ONLY PAGE, DELIBERATELY ───────────────────────────────────
 *
 * No button erases anything. 16.B.21.8 was retired for exactly this reason: an
 * audited console path to correct a contact would be overwritten by the next
 * sync, and a correction that looks applied and is not is worse than no button.
 * The actions live where the data lives.
 */
export default async function ReachPage() {
  await requireAdmin();
  const supabase = supabaseService();

  const [
    { count: suppressions },
    { count: contacts },
    { count: tickets },
    { count: auditRows },
    { count: conversations },
    { count: memories },
  ] = await Promise.all([
    supabase.from("data_subject_suppressions").select("*", { count: "exact", head: true }),
    supabase.from("contacts").select("*", { count: "exact", head: true }),
    supabase.from("tickets").select("*", { count: "exact", head: true }),
    supabase.from("audit_logs").select("*", { count: "exact", head: true }),
    supabase.from("ai_conversations").select("*", { count: "exact", head: true }),
    supabase.from("persistent_memory").select("*", { count: "exact", head: true }),
  ]);

  /**
   * The reach table. `reaches` is deliberately three-valued:
   *
   *   yes     the suppression list covers it and a sync consults it
   *   no      the record survives, and this is what must be said out loud
   *   partly  keyed fields are covered and free text in the same table is not
   *
   * A boolean would have forced every "partly" into one of the other two, and
   * both roundings are wrong in a way somebody would rely on.
   */
  const ROWS: Array<{
    where: string;
    reaches: "yes" | "no" | "partly";
    detail: string;
    count?: number | null;
  }> = [
    {
      where: "contacts, and the POC fields on service lines",
      reaches: "yes",
      count: contacts,
      detail:
        "The suppression list is consulted by both contact-writing syncs BEFORE they write, so a suppressed person is not re-created the same night. This is the one place erasure holds.",
    },
    {
      where: "Laravel, Lark and Freshdesk — the source systems",
      reaches: "no",
      detail:
        "They still hold the record, and nothing here can change that: this system is read-only by design and never writes back to a source. Only somebody with access to those systems can act there. Our copy follows on the next sync, in that direction and no other.",
    },
    {
      where: "tickets — subject and description",
      reaches: "partly",
      count: tickets,
      detail:
        "The keyed field (requester_email) is covered. A person named inside a subject line or a description is not, and scanning for them is not a substitute: a phone-number regex over the knowledge base measured 7 hits, all 7 false positives.",
    },
    {
      where: "audit_logs",
      reaches: "no",
      count: auditRows,
      detail:
        "Append-only at the database (migration 0060 revokes UPDATE and DELETE from the service role itself, verified live). That is the property that makes the log worth anything, and it means a name recorded in an audit row stays there.",
    },
    {
      where: "ai_conversations — questions and answers",
      reaches: "no",
      count: conversations,
      detail:
        "Free text written by a person and by MIRA. Not keyed on anybody, so nothing here can find a subject in it reliably, and a scan that is mostly false positives would produce a worse answer than an honest gap.",
    },
    {
      where: "persistent_memory — what MIRA has been taught",
      reaches: "no",
      count: memories,
      detail:
        "Human corrections, stored as text. Same shape as the row above: reviewable one at a time by a person, not reachable by a key.",
    },
    {
      where: "the nightly backups",
      reaches: "no",
      detail:
        "Every night's database dump is committed to an orphan branch, so each one carries the record as it stood that night. Git keeps history: removing a person from those means rewriting the branch, not deleting a file.",
    },
  ];

  const tone = (r: string) => (r === "yes" ? "success" : r === "partly" ? "warning" : "danger");

  return (
    <>
      <PageHeader
        title="What erasure reaches"
        description="Before replying to a request to be erased, read this. The suppression list is real and it is not a deletion — and a reply that says “erased” while the record is still in the CRM is a false statement in writing."
        crumbs={[{ label: "Platform", href: "/admin/platform" }, { label: "What erasure reaches" }]}
      />

      <StatRow>
        <Stat
          value={suppressions ?? 0}
          label="people on the suppression list"
          tone={(suppressions ?? 0) > 0 ? "warning" : "neutral"}
          note={
            (suppressions ?? 0) === 0
              ? "nobody has asked yet — the mechanism is live either way"
              : "consulted by both contact-writing syncs before every write"
          }
        />
        <Stat
          value={ROWS.filter((r) => r.reaches === "no").length}
          label="places it does not reach"
          tone="warning"
          note="listed below, with the reason for each"
        />
      </StatRow>

      <Callout tone="warning" className="mt-4 max-w-4xl">
        <span>
          <strong>Suppression is not deletion.</strong> It stops our copy being re-created by the
          nightly syncs. It does not remove the record from Laravel, Lark or Freshdesk, and it does
          not touch anything already written to an append-only table or a published backup. Say what
          is true, and say which system the person needs to be removed from.
        </span>
      </Callout>

      <SectionHeader
        title="Where a person's data sits"
        description="Counts are read live on every load, so a figure here is either right or visibly wrong — never quietly stale."
      />
      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>Where</TH>
              <TH>Rows</TH>
              <TH>Erasure reaches it</TH>
              <TH hideBelow="md">Why</TH>
            </TR>
          </THead>
          <TBody>
            {ROWS.map((r) => (
              <TR key={r.where}>
                <TD className="font-medium">{r.where}</TD>
                <TD className="tabular-nums text-muted-foreground">
                  {/* A dash, never a zero. "Not counted from here" and "empty"
                      are different facts, and on this page the first one is
                      the whole point. */}
                  {r.count != null ? r.count.toLocaleString() : "—"}
                </TD>
                <TD>
                  <Badge tone={tone(r.reaches) as "success" | "warning" | "danger"}>{r.reaches}</Badge>
                </TD>
                <TD hideBelow="md" className="max-w-xl text-xs text-muted-foreground">
                  {r.detail}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>

      {/* The `md` breakpoint hides the reason column, and the reason is the
          content — so it is repeated below rather than lost. A narrow screen
          may show less; it may not show something different. */}
      <div className="mt-4 space-y-3 md:hidden">
        {ROWS.map((r) => (
          <div key={r.where} className="text-xs">
            <div className="font-medium">{r.where}</div>
            <p className="text-muted-foreground">{r.detail}</p>
          </div>
        ))}
      </div>

      <Panel className="mt-8 max-w-4xl" title="What to do instead">
        <div className="space-y-3 p-4 text-sm">
          <p>
            <strong>To answer an access request</strong>, run{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">node scripts/subject-export.mjs</code>{" "}
            with an email, or a full name and phone together. A name alone is refused: 294 client
            names in this data cover more than one person, so a name-only export hands somebody a
            stranger&rsquo;s records. It writes to a file and will not run unless that file is
            git-ignored.
          </p>
          <p>
            <strong>To stop our copy being re-created</strong>, add the person to{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">data_subject_suppressions</code> —
            email, or full name and phone. Never a name alone, for the same reason.
          </p>
          <p>
            <strong>To actually remove the record</strong>, do it in Laravel, Lark or Freshdesk. That
            is not a limitation of this page; it is the architecture. Nothing here writes back to a
            source system, which is what makes every figure in this console traceable to one.
          </p>
          <p className="text-muted-foreground">
            The full reasoning, including the two real defects found building the matcher, is roadmap
            §16.B.21 —{" "}
            <Link className="underline" href="/admin/roadmap">
              on the roadmap
            </Link>
            .
          </p>
        </div>
      </Panel>
    </>
  );
}
