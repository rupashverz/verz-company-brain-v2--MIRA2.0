import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { ExternalLink, ArrowUpRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, SectionHeader } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { when } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * Platform — the connections themselves, and how their last run went.
 *
 * SPLIT UP 2026-08-17 (§2.10.2). This page used to be six unrelated sections on
 * one screen: connections, client sites that disagree with our records, refused
 * requests, recent questions, backups and export, and the audit log. Rupash:
 * *"platform has many things ... instead should have separate sub pages under
 * platform"*.
 *
 * The mix was the problem rather than the length. Configuration and history are
 * different jobs — one is a thing you change, the other is a thing that
 * happened — and a page that holds both becomes where everything lands because
 * nothing else obviously owns it. So:
 *
 *   Platform   connections, site health, backups and export   things you CHANGE
 *   Activity   questions, quality, refusals, the audit log    things that HAPPENED
 *
 * Each screen now issues two or three queries where this one issued eleven,
 * which is also what stops them getting slower as the tables grow.
 */
export default async function PlatformPage() {
  await requireAdmin();

  const supabase = supabaseService();

  const [{ data: connections }, { count: unhealthySites }] = await Promise.all([
    supabase
      .from("connections")
      .select("key, name, kind, status, schedule, last_run_at, last_run_status, last_run_summary")
      .order("key"),
    supabase
      .from("site_checks")
      .select("*", { count: "exact", head: true })
      .neq("finding", "ok")
      .is("acknowledged_at", null),
  ]);

  const tone = (s: string | null) =>
    s === "ok" || s === "success" ? "success" : s === "degraded" ? "warning" : s ? "danger" : "neutral";

  return (
    <>
      <PageHeader
        title="Connections & syncs"
        description="Every source the Brain reads, and how its last run went."
      />

      <Panel
        title="Sources"
        count={(connections ?? []).length}
        description="degraded means the run finished but something did not reconcile, which is a different problem from a failure. Open a source for its full run history."
      >
        <TableWrap flush>
        <Table>
          <THead>
            <tr>
              {["Source", "Schedule", "Last run", "Status", "What happened"].map((h) => (
                <TH key={h}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {(connections ?? []).map((c) => (
              <TR key={c.key}>
                <TD className="font-medium">
                  {/* The name is the way in. A list row that names a thing and
                      offers no way to open it is where somebody stops. */}
                  <Link
                    href={`/admin/platform/connections/${encodeURIComponent(c.key)}`}
                    className="hover:text-brand hover:underline"
                  >
                    {c.name}
                  </Link>
                </TD>
                <TD className="text-xs text-muted-foreground">{c.schedule ?? "manual"}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                  {c.last_run_at ? when(c.last_run_at) : "never"}
                </TD>
                <TD>
                  {c.last_run_status ? (
                    <Badge tone={tone(c.last_run_status)}>{c.last_run_status}</Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TD>
                <TD className="max-w-[380px] text-xs text-muted-foreground">
                  {c.last_run_summary ?? "—"}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
        </TableWrap>
      </Panel>

      <SectionHeader
        title="Run one now"
        description="These open GitHub, where the button is. Running them from inside this page needs a token with actions:write — the workflows themselves already accept a manual trigger, so this is a credential decision rather than a build."
      />
      <div className="flex flex-wrap gap-2">
        {[
          ["daily-backup.yml", "Back up now"],
          ["scheduled-sync.yml", "Sync Freshdesk"],
          ["sync-users.yml", "Sync the Lark directory"],
          ["live-site-checks.yml", "Check client sites"],
        ].map(([file, label]) => (
          <a
            key={file}
            href={`https://github.com/rupashverz/verz-company-brain/actions/workflows/${file}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-[13px] hover:bg-muted"
          >
            {label}
            <ExternalLink className="size-3.5 text-muted-foreground" />
          </a>
        ))}
      </div>

      <SectionHeader title="Elsewhere" />
      <div className="grid gap-2 sm:grid-cols-2">
        {[
          {
            href: "/admin/platform/site-health",
            title: "Client site health",
            note: `${unhealthySites ?? 0} domains disagree with our records`,
          },
          {
            href: "/admin/platform/backups",
            title: "Backups & export",
            note: "Nightly to GitHub, and CSV or JSON on demand",
          },
          {
            // 16.B.21.9. On this index rather than buried in a script's
            // output, because the person who needs it is the one drafting the
            // reply to a data-subject request, and they are here.
            href: "/admin/platform/reach",
            title: "What erasure reaches",
            note: "Suppression is not deletion — read before replying to a request",
          },
          {
            href: "/admin/activity/questions",
            title: "Questions",
            note: "Everything asked, on every channel",
          },
          {
            href: "/admin/activity/refusals",
            title: "Refused requests",
            note: "Who was turned away, and why",
          },
        ].map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="flex items-start gap-2 rounded-lg border bg-card px-3 py-2.5 hover:bg-muted/50"
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{l.title}</div>
              <div className="text-xs text-muted-foreground">{l.note}</div>
            </div>
            <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </>
  );
}
