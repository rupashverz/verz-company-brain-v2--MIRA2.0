import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { ExternalLink, Download } from "lucide-react";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, SectionHeader } from "@/components/ui/section";

export const dynamic = "force-dynamic";

const EXPORTABLE = [
  "clients",
  "websites",
  "contacts",
  "maintenance_plans",
  "service_lines",
  "tickets",
  "employees",
  "knowledge_documents",
  "ai_conversations",
  "audit_logs",
];

/**
 * Backups and export. Split out of Platform (§2.10.2).
 *
 * Both halves move data OUT of the system, which is why they belong on one page
 * and why that page is not the same one as the connections that bring data in.
 */
export default async function BackupsPage() {
  await requireAdmin();

  return (
    <>
      <PageHeader
        title="Backups & export"
        description="The database is backed up to GitHub every night at 01:00 Singapore, onto an orphan backups branch, and MIRA sends a message either way. Everything here can also be run on demand."
      />

      <Panel title="Run a backup" bodyClassName="p-3">
      <a
        href="https://github.com/rupashverz/verz-company-brain/actions/workflows/daily-backup.yml"
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-[13px] hover:bg-muted"
      >
        Back up now
        <ExternalLink className="size-3.5 text-muted-foreground" />
      </a>
      <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Not gzipped, deliberately. Git is a delta store, so uncompressed ndjson in stable row order
        costs a few hundred KB a day where a tarball would cost the full 5.9MB every night. It does
        mean real client data lives in git, which was flagged as a decision rather than assumed.
      </p>
      </Panel>

      <Panel
        className="mt-4"
        bodyClassName="p-3"
        title="Export"
        count={EXPORTABLE.length}
        description="CSV or JSON, straight down. Every export is recorded in the audit log, because this is the one place whose whole purpose is moving client data out of the system. An export that cannot be recorded is refused rather than served."
      >
      <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {EXPORTABLE.map((t) => (
          <div key={t} className="flex items-center gap-2 text-xs">
            <code className="min-w-0 flex-1 truncate text-muted-foreground">{t}</code>
            <a
              href={`/api/admin/export?table=${t}&format=csv`}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              <Download className="size-3" /> csv
            </a>
            <a href={`/api/admin/export?table=${t}&format=json`} className="text-brand hover:underline">
              json
            </a>
          </div>
        ))}
      </div>

      </Panel>

      <Panel className="mt-4" bodyClassName="p-3" title="Import">
      <div className="max-w-3xl space-y-3 text-[13px] leading-relaxed text-muted-foreground">
        <p>
          <strong className="text-foreground">There is deliberately no CSV upload here</strong>, and
          it is worth saying why rather than leaving a gap. Every table in this database has foreign
          keys, generated columns and triggers: <code>websites.domain</code> is computed from the URL,
          a super admin&apos;s role is refused by the database itself, renewal history must stay one
          row per contract period. A generic importer either ignores all of that and corrupts things
          quietly, or reimplements it and drifts from the real rules within a month.
        </p>
        <p>
          What people actually need is already here and safer for it:{" "}
          <Link href="/admin/people" className="text-brand hover:underline">
            bulk role assignment
          </Link>{" "}
          on People,{" "}
          <Link href="/admin/knowledge" className="text-brand hover:underline">
            add a document
          </Link>{" "}
          on Knowledge, and the sync scripts for anything at scale — each of which has a dry run, a
          report, and fifteen integrity checks that run afterwards and exit non-zero. If a specific
          bulk change is needed regularly, that is worth building as its own action with its own
          checks, not as a spreadsheet that can write anywhere.
        </p>
      </div>
      </Panel>
    </>
  );
}
