import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, EmptyState } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when, whenDate } from "@/lib/ui";
import { LABELS } from "../findings-table";
import { FormsPanel, type FormRun, type ConfiguredForm } from "../forms-panel";

export const dynamic = "force-dynamic";

/**
 * One watched site, and every check ever run against it.
 *
 * WHY A QUERY PARAM RATHER THAN A ROUTE SEGMENT. A site key can carry a path —
 * `wp.verzinc.com/live_beacons` — and a slash in a dynamic segment either
 * needs double-encoding or splits into two segments that Next then cannot
 * match. `?site=` sidesteps a whole class of routing bugs for a screen that is
 * always reached by clicking a link anyway.
 *
 * THE HISTORY IS THE POINT. `site_checks` holds one row per site, so it can
 * only ever say what is true now — an intermittent fault and a permanent one
 * look identical there, and intermittent is the harder one to catch by hand.
 * `site_check_runs` (0084) answers the questions that actually get asked: has
 * this been failing all week or only since this morning, when did the
 * certificate warning first appear, did last night's outage recover on its own.
 */
export default async function SiteDetailPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  await requireAdmin();

  const site = typeof searchParams.site === "string" ? searchParams.site : "";
  if (!site) {
    return (
      <>
        <PageHeader title="Site history" />
        <EmptyState title="No site named" description="Open this from a row on the Site health screen." />
      </>
    );
  }

  const supabase = supabaseService();

  const [{ data: watched }, { data: latest }, { data: runs, count }, { data: formRuns }] = await Promise.all([
    supabase.from("site_watchlist").select("domain, label, active, forms, created_at, clients(name)").eq("domain", site).maybeSingle(),
    supabase.from("site_checks").select("*").eq("domain", site).maybeSingle(),
    supabase
      .from("site_check_runs")
      .select("*", { count: "exact" })
      .eq("domain", site)
      .order("checked_at", { ascending: false })
      .limit(100),
    // Per-form history (0085), grouped below. Capped generously: this is a
    // handful of forms across a few weeks, not a table scan.
    supabase
      .from("form_check_runs")
      .select("*")
      .eq("domain", site)
      .order("checked_at", { ascending: false })
      .limit(300),
  ]);

  // Grouped by form URL, which is what identifies a form to a person — and
  // survives the list being reordered or a form being re-pasted, which an
  // array index or a generated id would not.
  const runsByForm: Record<string, FormRun[]> = {};
  for (const r of (formRuns ?? []) as FormRun[]) {
    (runsByForm[r.form_url] ||= []).push(r);
  }
  const configuredForms = (Array.isArray(watched?.forms) ? watched.forms : []) as ConfiguredForm[];

  const client = watched?.clients as { name?: string } | { name?: string }[] | null;
  const clientName = Array.isArray(client) ? client[0]?.name ?? null : client?.name ?? null;

  const layer = (label: string, value: boolean | null | undefined, detail?: string) => (
    <div className="flex items-center gap-2 text-[13px]">
      <Badge tone={value === true ? "success" : value === false ? "danger" : "neutral"}>
        {value === true ? "ok" : value === false ? "failed" : "not checked"}
      </Badge>
      <span className="font-medium">{label}</span>
      {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
    </div>
  );

  const verdict = (f: string | null) => {
    if (!f) return <span className="text-xs text-muted-foreground">—</span>;
    if (f === "ok") return <Badge tone="success">ok</Badge>;
    const l = LABELS[f] ?? { text: f, tone: "warning" as const };
    return <Badge tone={l.tone}>{l.text}</Badge>;
  };

  return (
    <>
      <PageHeader
        title={site}
        description={
          [clientName, watched?.label, watched ? null : "Not on the watchlist — history from manual checks only"]
            .filter(Boolean)
            .join(" · ") || undefined
        }
      />

      <p className="mb-4 text-[13px]">
        <Link href="/admin/platform/site-health" className="text-brand hover:underline">
          ← Back to Site health
        </Link>
      </p>

      {latest && (
        <Panel
          className="mb-4"
          title="Latest result"
          description="The most recent check. Every layer is recorded separately, because they fail independently and for different people."
          bodyClassName="p-3"
        >
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {verdict(latest.finding as string | null)}
            <span className="text-xs text-muted-foreground">
              {latest.last_checked_at ? when(latest.last_checked_at as string) : "never"}
              {latest.checked_scope ? ` · ${latest.checked_scope}` : ""}
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            {layer("Nameservers", latest.ns_ok as boolean | null, (latest.ns_records as string[] | null)?.slice(0, 2).join(", "))}
            {layer("A record", latest.a_ok as boolean | null, (latest.a_records as string[] | null)?.slice(0, 2).join(", "))}
            {layer("Mail (MX)", latest.mx_ok as boolean | null, (latest.mx_records as string[] | null)?.slice(0, 1).join(", "))}
            {layer(
              "Site responds",
              latest.reachable as boolean | null,
              latest.http_status ? `HTTP ${latest.http_status}` : (latest.check_error as string) ?? undefined
            )}
            {layer(
              "Certificate",
              latest.cert_valid_to ? (latest.cert_days_remaining as number) >= 0 : null,
              latest.cert_valid_to
                ? `to ${whenDate(latest.cert_valid_to as string)} (${latest.cert_days_remaining}d)`
                : "no certificate read"
            )}
            {layer(
              "Forms",
              latest.forms_ok as boolean | null,
              (latest.form_results as Array<{ url: string }> | null)?.length
                ? `${(latest.form_results as unknown[]).length} checked`
                : "none configured"
            )}
          </div>
        </Panel>
      )}

      {/* Forms first: they are what somebody came here to retest. The
          whole-site history below is context for them. */}
      <FormsPanel domain={site} forms={configuredForms} runsByForm={runsByForm} />

      <Panel
        title="Check history"
        count={count ?? 0}
        description="One row per check, newest first. This is what tells a fault that has been there all week apart from one that started this morning."
      >
        {!runs?.length ? (
          <div className="p-3">
            <EmptyState
              title="No history yet"
              description={
                // Said plainly rather than shown as an empty table: history
                // only starts accumulating from the first check AFTER 0084,
                // so an established site can legitimately have none.
                "History records every check from now on. Run a check, or wait for tonight's run at 03:30 SGT."
              }
            />
          </div>
        ) : (
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  {["When", "Verdict", "NS", "A", "MX", "HTTP", "Cert", "Forms", "How"].map((h) => (
                    <TH key={h}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>
                {runs.map((r) => {
                  const ok = (v: boolean | null) => (v === true ? "ok" : v === false ? "fail" : "—");
                  const tone = (v: boolean | null) =>
                    v === false ? "text-danger" : v === true ? "text-muted-foreground" : "text-muted-foreground/60";
                  return (
                    <TR key={r.id as string}>
                      <TD className="whitespace-nowrap text-xs tabular">{when(r.checked_at as string)}</TD>
                      <TD>{verdict(r.finding as string | null)}</TD>
                      <TD className={`text-xs ${tone(r.ns_ok as boolean | null)}`}>{ok(r.ns_ok as boolean | null)}</TD>
                      <TD className={`text-xs ${tone(r.a_ok as boolean | null)}`}>{ok(r.a_ok as boolean | null)}</TD>
                      <TD className={`text-xs ${tone(r.mx_ok as boolean | null)}`}>{ok(r.mx_ok as boolean | null)}</TD>
                      <TD className={`text-xs ${tone(r.reachable as boolean | null)}`}>
                        {r.http_status ? String(r.http_status) : ok(r.reachable as boolean | null)}
                      </TD>
                      <TD className="text-xs tabular text-muted-foreground">
                        {r.cert_days_remaining != null ? `${r.cert_days_remaining}d` : "—"}
                      </TD>
                      <TD className={`text-xs ${tone(r.forms_ok as boolean | null)}`}>{ok(r.forms_ok as boolean | null)}</TD>
                      <TD className="text-xs text-muted-foreground">{(r.checked_scope as string) ?? "—"}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Showing the most recent 100 checks. A blank column means that layer was{" "}
        <strong className="text-foreground">not checked</strong> on that run, which is deliberately different from
        passing — an erroring check that reads as a passing one is the single failure this checker is written to avoid.
      </p>
    </>
  );
}
