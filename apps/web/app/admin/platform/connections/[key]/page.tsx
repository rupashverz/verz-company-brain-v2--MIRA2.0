import { notFound } from "next/navigation";
import { AlertTriangle, Clock } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { Panel, Callout } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { Stat, StatRow } from "@/components/ui/stat";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";
import { TestConnectionButton } from "./test-button";
import { RunSyncButton } from "./run-button";

/** Mirrors RUNNABLE_SYNCS in scripts/worker.mjs. Deliberately a literal
 *  rather than a fetch: the worker is the authority on what it can run, and
 *  the honest way to keep these in step is a check that fails loudly, which
 *  `npm run eval:runnable-syncs` does, not a lookup that hides a mismatch. */
const RUNNABLE = new Set(["laravel", "lark", "freshdesk", "lark_wiki"]);

export const dynamic = "force-dynamic";

/**
 * One connection, and every run it has had.
 *
 * WHY THIS PAGE EXISTS, AND WHY IT NEEDED A MIGRATION FIRST. The Platform list
 * shows `connections.last_run_*` — three columns, overwritten on every run. A
 * detail page built on those would have shown the same three facts in a bigger
 * font, which is the version of this screen that gets built by default and
 * helps nobody. The questions actually asked when a sync looks wrong are all
 * about the PREVIOUS runs: has this been failing all week or once tonight, is
 * the row count drifting, how often does "degraded" happen. 0065 keeps them.
 *
 * TWO SOURCES, AND THE PAGE SAYS WHICH IS WHICH, because they are complete in
 * different ways and quietly merging them would be a lie:
 *
 *   `connection_runs`  every run, INCLUDING the ones that crashed — written by
 *                      recordRun() on both paths. Status, duration, one line.
 *   `audit_logs`       the counts, for runs that got far enough to write one.
 *                      Rich (serviceLinesUpserted: 6211) and, by construction,
 *                      only ever present for runs that finished.
 *
 * A history assembled from `audit_logs` alone would contain every success and
 * no failures — looking complete and healthy while missing exactly the runs
 * somebody came here to find.
 */

/** Which script writes the audit rows for a given connection. */
const SCRIPT_FOR: Record<string, string[]> = {
  laravel: ["sync-laravel.mjs"],
  lark: ["sync-lark.mjs"],
  lark_directory: ["sync-lark-users.mjs", "sync-lark-group-members.mjs"],
  freshdesk: ["sync-freshdesk.mjs"],
  live_checks: ["check-live-vs-records.mjs"],
};

const tone = (s: string | null) =>
  s === "ok" || s === "success"
    ? "success"
    : s === "degraded"
      ? "warning"
      : s
        ? "danger"
        : "neutral";

function duration(ms: number | null) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 90_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

export default async function ConnectionDetailPage({ params }: { params: { key: string } }) {
  await requireAdmin();

  const supabase = supabaseService();
  const key = decodeURIComponent(params.key);

  const { data: connection } = await supabase
    .from("connections")
    .select("key, name, kind, status, schedule, last_run_at, last_run_status, last_run_summary")
    .eq("key", key)
    .maybeSingle();

  if (!connection) notFound();

  const scripts = SCRIPT_FOR[key] ?? [];

  const [runsResult, auditResult] = await Promise.all([
    supabase
      .from("connection_runs")
      .select("id, status, summary, details, duration_ms, created_at")
      .eq("connection_key", key)
      .order("created_at", { ascending: false })
      .limit(50),
    scripts.length
      ? supabase
          .from("audit_logs")
          .select("id, actor_id, action, metadata, created_at")
          .in("actor_id", scripts)
          .order("created_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [], error: null }),
  ]);

  // The table only exists once 0065 has been applied. Say so plainly rather
  // than erroring — the rest of this page is still true and still useful, and
  // a screen that dies entirely because one of its two queries is ahead of the
  // database is how a pending migration turns into a broken console.
  const historyMissing = Boolean(runsResult.error);
  const runs = runsResult.data ?? [];
  const audits = auditResult.data ?? [];

  const failures = runs.filter((r) => r.status === "failed").length;
  const degraded = runs.filter((r) => r.status === "degraded").length;
  const timed = runs.filter((r) => r.duration_ms != null).map((r) => r.duration_ms as number);
  const medianMs = timed.length
    ? [...timed].sort((a, b) => a - b)[Math.floor(timed.length / 2)]
    : null;

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {connection.name}
            <Badge tone={tone(connection.last_run_status)}>
              {connection.last_run_status ?? "never run"}
            </Badge>
          </span>
        }
        description={`${connection.kind} · ${connection.schedule ?? "manual"} · last run ${
          connection.last_run_at ? when(connection.last_run_at) : "never"
        }`}
        crumbs={[
          { label: "Platform", href: "/admin/platform" },
          { label: connection.name },
        ]}
        actions={
          <div className="flex items-center gap-3">
            {/* 2.5.1.2 / 2.10.4.2 — the first control on a screen that has only
                ever reported. It enqueues a job for the VPS worker rather than
                testing here, because Laravel's MySQL host whitelists source
                IPs and Vercel is not on that list; see the API route. */}
            <TestConnectionButton connectionKey={connection.key} />
            {/* 2.4.5.3 / 2.5.1.3 / 2.10.4.1 — and only for the connections
                that HAVE a script. RUNNABLE_SYNCS in worker.mjs is the
                authority; a button offered for a connection the worker
                would refuse is a control that looks configured and is not,
                which this console has already shipped once. `lark_directory`
                is absent because two scripts write it and running one from a
                button bearing the connection's name would do half of what
                the label says. */}
            {RUNNABLE.has(connection.key) && (
              <RunSyncButton connectionKey={connection.key} name={connection.name} />
            )}
          </div>
        }
      />

      {connection.last_run_summary && (
        <Callout tone={connection.last_run_status === "ok" ? "neutral" : "warning"} className="mb-4">
          <span>
            <strong>Last run · </strong>
            {typeof connection.last_run_summary === "string"
              ? connection.last_run_summary
              : JSON.stringify(connection.last_run_summary)}
          </span>
        </Callout>
      )}

      {historyMissing ? (
        <Callout tone="warning" className="mb-4">
          <span>
            <strong>Run history is not recorded yet. </strong>
            Migration <code>0065_connection_runs.sql</code> has not been applied, so only the latest
            run is kept — which is the state this page exists to fix. Everything above is current;
            the history below fills in from the next run onward. Apply it with{" "}
            <code>npx supabase db push --linked</code>.
          </span>
        </Callout>
      ) : (
        <StatRow className="mb-4">
          <Stat label="Runs recorded" value={runs.length} note="most recent 50" />
          <Stat
            label="Failed"
            value={failures}
            tone={failures ? "danger" : "neutral"}
            note="did not finish"
          />
          <Stat
            label="Degraded"
            value={degraded}
            tone={degraded ? "warning" : "neutral"}
            note="rows landed, checks failed"
          />
          <Stat label="Median duration" value={duration(medianMs)} note="across recorded runs" />
        </StatRow>
      )}

      <Panel
        title="Run history"
        count={historyMissing ? undefined : runs.length}
        description="Every run, including the ones that crashed. A run that dies never writes an audit row, so this is the only place a failure is kept."
      >
        {runs.length === 0 ? (
          <div className="p-3">
            <EmptyState
              icon={<Clock className="size-4" />}
              title={historyMissing ? "Nothing recorded yet" : "No runs recorded since 0065"}
              description={
                historyMissing
                  ? "The table does not exist yet. See the note above."
                  : "The table is in place and will fill in from the next run of this sync."
              }
            />
          </div>
        ) : (
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  <TH>When</TH>
                  <TH>Status</TH>
                  <TH>Took</TH>
                  <TH>What happened</TH>
                </tr>
              </THead>
              <TBody>
                {runs.map((r) => (
                  <TR key={r.id}>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {when(r.created_at)}
                    </TD>
                    <TD className="whitespace-nowrap">
                      <Badge tone={tone(r.status)}>{r.status}</Badge>
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {duration(r.duration_ms)}
                    </TD>
                    <TD className="max-w-[520px] text-[13px]">
                      {r.summary ?? <span className="text-muted-foreground/60">—</span>}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      {scripts.length > 0 && (
        <Panel
          className="mt-4"
          title="What each finished run changed"
          count={audits.length}
          description="From the audit log, which the sync writes itself once the work is done. Present only for runs that finished — which is why it is shown beside the run history rather than merged into it."
        >
          {audits.length === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={<AlertTriangle className="size-4" />}
                title="No audit entries"
                description={`Nothing has been recorded by ${scripts.join(" or ")}. If the run history above shows successful runs, that disagreement is itself worth looking at.`}
              />
            </div>
          ) : (
            <TableWrap flush>
              <Table>
                <THead>
                  <tr>
                    <TH>When</TH>
                    <TH>Counts</TH>
                  </tr>
                </THead>
                <TBody>
                  {audits.map((a) => {
                    const m = (a.metadata ?? {}) as Record<string, unknown>;
                    const pairs = Object.entries(m).filter(
                      ([, v]) => typeof v === "number" || typeof v === "string"
                    );
                    return (
                      <TR key={a.id}>
                        <TD className="whitespace-nowrap align-top text-xs text-muted-foreground tabular">
                          {when(a.created_at)}
                        </TD>
                        <TD>
                          {pairs.length === 0 ? (
                            <span className="text-muted-foreground/60">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                              {pairs.map(([k, v]) => (
                                <span key={k}>
                                  <span className="text-muted-foreground">{k}</span>{" "}
                                  <span className="tabular">{String(v)}</span>
                                </span>
                              ))}
                            </div>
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
      )}

      <p className="mt-6 text-xs text-muted-foreground">
        Runs are recorded by <code>scripts/record-run.mjs</code>, on both the success and the failure
        path. Nothing on this page can be edited: <code>connection_runs</code> is append-only, so the
        record of a bad night survives.
      </p>
    </>
  );
}
