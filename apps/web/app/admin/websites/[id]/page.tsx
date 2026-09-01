import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { getWebsite360 } from "@/lib/brain/website360";
import { PageHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { Badge } from "@/components/ui/badge";
import { Stat } from "@/components/ui/stat";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/section";
import { whenDate } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * One website. Roadmap §14.
 *
 * The page a support agent needs and did not have. Its reason for existing is
 * the top row: **is this site covered by a live contract, and are there hours
 * left**. Maintenance attaches to a domain, service credits attach to the plan,
 * and the ticket is about the domain, so that question spans three tables and
 * previously had to be joined by eye on the client screen.
 *
 * The data comes from `lib/brain/website360.ts` rather than being queried here,
 * so this screen and any future MIRA tool answer from one implementation. Two
 * callers building the same picture separately is the failure this repo keeps
 * re-learning.
 *
 * Hours are shown and NOT redacted, deliberately. Rupash: "service credits
 * balances can be visible to staffs as those are not sensitive data." The
 * contract VALUE is the commercial figure and is not on this page.
 */

const STATUS_TONE = {
  maintained: "success",
  infrastructure: "brand",
  lapsed: "warning",
  no_dated_records: "neutral",
} as const;

const STATUS_LABEL = {
  maintained: "Maintained",
  infrastructure: "Infrastructure only",
  lapsed: "Lapsed",
  no_dated_records: "No dated records",
} as const;

export default async function WebsitePage({ params }: { params: { id: string } }) {
  await requireAdmin();
  const supabase = supabaseService();
  const site = await getWebsite360(supabase, params.id);
  if (!site) notFound();

  const status = site.site_status as keyof typeof STATUS_LABEL;
  const c = site.coverage;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/websites"
          className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All websites
        </Link>
        <PageHeader
          title={site.website.domain ?? site.website.primary_url ?? "Website"}
          description={
            site.client ? (
              <>
                Owned by{" "}
                <Link href={`/admin/clients/${site.client.id}`} className="text-brand hover:underline">
                  {site.client.name}
                </Link>
              </>
            ) : (
              "Not linked to any client"
            )
          }
          crumbs={[
            { label: "Websites", href: "/admin/websites" },
            // The domain, not the id: the id is in the URL and means nothing
            // to a reader, and a crumb saying "Website" would tell them only
            // what they can already see from the heading.
            { label: site.website.domain ?? site.website.primary_url ?? "Website" },
          ]}
          actions={<Badge tone={STATUS_TONE[status] ?? "neutral"}>{STATUS_LABEL[status] ?? status}</Badge>}
        />
      </div>

      {site.live_problem ? (
        <Callout tone="danger">
          This site failed its last check ({site.live_problem.verdict}
          {site.live_problem.http_status ? `, HTTP ${site.live_problem.http_status}` : ""}
          {site.live_problem.last_checked_at ? `, ${whenDate(site.live_problem.last_checked_at)}` : ""}).
        </Callout>
      ) : null}

      {/* The question this page exists to answer, at the top and in words. */}
      <Panel
        title="Support coverage"
        description="Whether work on THIS site is covered by a live maintenance contract, and how many service-credit hours remain. Hours are operational and deliberately visible to all staff; contract value is not shown here."
      >
        {c.covered_by_live_contract ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat value="Covered" label="Live contract" tone="success" note={c.plan_type ?? undefined} />
            <Stat value={c.contract_ends ?? "—"} label="Contract ends" />
            <Stat
              value={c.hours_remaining ?? "—"}
              secondary={c.hours_contracted != null ? `/ ${c.hours_contracted}` : undefined}
              label="Hours remaining"
              tone={Number(c.hours_remaining ?? 0) <= 0 ? "warning" : "neutral"}
              note={c.credit_type ? `${c.credit_type} credits` : undefined}
            />
            <Stat value={c.hours_used ?? "—"} label="Hours used" />
          </div>
        ) : (
          <Callout tone="warning">
            No live maintenance contract covers this site. Work on it is chargeable unless a plan is added.
            {site.maintenance.length
              ? ` The last contract ended ${site.maintenance[0]?.end_date ?? "at an unrecorded date"}.`
              : " No maintenance contract has ever been recorded against it."}
          </Callout>
        )}
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Infrastructure" count={site.hosting.length + site.ssl.length + site.domains.length + site.cdn.length}>
          {site.hosting.length + site.ssl.length + site.domains.length + site.cdn.length === 0 ? (
            <EmptyState title="No domain, hosting, SSL or CDN records" />
          ) : (
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>Type</TH>
                    <TH>Provider</TH>
                    <TH>Expires</TH>
                    <TH>Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {[...site.domains, ...site.hosting, ...site.ssl, ...site.cdn].map((l) => (
                    <TR key={l.id}>
                      <TD className="capitalize">{l.line_type}</TD>
                      <TD>{l.provider ?? l.plan_name ?? "—"}</TD>
                      <TD>{l.expires_at ?? "—"}</TD>
                      <TD>
                        <Badge tone={l.status === "Active" ? "success" : "neutral"}>{l.status ?? "—"}</Badge>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          )}
        </Panel>

        <Panel
          title="Contacts"
          count={site.contacts.length}
          description="Held at company level, so all are listed. A star marks a contact whose email domain matches this site, who is usually but not always the right person."
        >
          {site.contacts.length === 0 ? (
            <EmptyState title="No contacts on the owning client" />
          ) : (
            <TableWrap>
              <Table>
                <THead>
                  <TR>
                    <TH>Name</TH>
                    <TH>Email</TH>
                    <TH>Phone</TH>
                  </TR>
                </THead>
                <TBody>
                  {site.contacts.slice(0, 10).map((ct) => (
                    <TR key={ct.id}>
                      <TD>
                        {ct.full_name ?? "—"}
                        {ct.matches_this_domain ? <span className="ml-1 text-brand">*</span> : null}
                      </TD>
                      <TD className="text-muted-foreground">{ct.email ?? "—"}</TD>
                      <TD className="text-muted-foreground">{ct.phone ?? "—"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          )}
        </Panel>
      </div>

      <Panel
        title="Maintenance history"
        count={site.maintenance.length}
        description="One row per renewal period, newest first. Laravel keeps a row per year, so a long-standing site has several of which usually one is current."
      >
        {site.maintenance.length === 0 ? (
          <EmptyState title="No maintenance contract recorded against this site" />
        ) : (
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Plan</TH>
                  <TH>Period</TH>
                  <TH>Hours</TH>
                  <TH>Credits</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {site.maintenance.map((p) => (
                  <TR key={p.id}>
                    <TD>{p.plan_type ?? "—"}</TD>
                    <TD className="text-muted-foreground">
                      {p.start_date ? whenDate(p.start_date) : "?"} → {p.end_date ? whenDate(p.end_date) : "?"}
                    </TD>
                    <TD>
                      {p.bal_man_hours ?? "—"}
                      {p.man_hours ? <span className="text-muted-foreground"> / {p.man_hours}</span> : null}
                    </TD>
                    <TD className="text-muted-foreground">{p.credit_type ?? "—"}</TD>
                    <TD>{p.is_current ? <Badge tone="success">Current</Badge> : null}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      <Panel
        title="Tickets about this site"
        count={site.tickets.length}
        description="Freshdesk tickets resolved to this specific domain, newest first."
      >
        {site.tickets.length === 0 ? (
          <EmptyState title="No tickets resolved to this site" />
        ) : (
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Subject</TH>
                  <TH>Requester</TH>
                  <TH>Status</TH>
                  <TH>Raised</TH>
                </TR>
              </THead>
              <TBody>
                {site.tickets.map((t) => (
                  <TR key={t.id}>
                    <TD className="max-w-md truncate">{t.subject}</TD>
                    <TD className="text-muted-foreground">{t.requester_email ?? "—"}</TD>
                    <TD>
                      <Badge tone={["open", "pending"].includes(String(t.status).toLowerCase()) ? "warning" : "neutral"}>
                        {t.status ?? "—"}
                      </Badge>
                    </TD>
                    <TD className="text-muted-foreground">{whenDate(t.created_at)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      {site.lines_removed_from_lark ? (
        <Panel
          title="Removed from the Lark renewals Base"
          count={site.lines_removed_from_lark.length}
          description="These lines were deleted at source and are kept as history. They are NOT upcoming renewals and must not be chased."
        >
          <TableWrap>
            <Table>
              <THead>
                <TR>
                  <TH>Type</TH>
                  <TH>Description</TH>
                  <TH>Expired</TH>
                  <TH>Removed</TH>
                </TR>
              </THead>
              <TBody>
                {site.lines_removed_from_lark.map((l) => (
                  <TR key={l.id}>
                    <TD className="capitalize">{l.line_type}</TD>
                    <TD className="max-w-md truncate text-muted-foreground">{l.description}</TD>
                    <TD className="text-muted-foreground">{l.expires_at ?? "—"}</TD>
                    <TD className="text-muted-foreground">{whenDate(l.source_deleted_at)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      ) : null}
    </div>
  );
}
