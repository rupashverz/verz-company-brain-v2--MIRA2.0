import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, ExternalLink } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { getClient360 } from "@/lib/brain/client360";
import { redactMoney } from "@/lib/brain/redact";
import { PageHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { whenDate } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * One client, everything about them. Roadmap §2.11.3.2.
 *
 * BUILT ON `getClient360`, THE SAME FUNCTION MIRA ANSWERS FROM. That is the
 * whole reason this page is small: the assembly — the contract status per
 * renewal year, paid versus free service credits, readable hosting labels,
 * whether Verz hosts it at all, and the live site findings that override the
 * record — is already written and already reasoned about. A second query here
 * would be a second opinion about what is true of a client, and this repo has
 * paid for that mistake before.
 *
 * THE MONEY CAPABILITY IS HONOURED, and that is not ceremony. `admin` and
 * `client.money` are separate capabilities on purpose, so a role can administer
 * people without seeing contract values. Reading this page with the service
 * role and rendering everything would hand commercial figures to an
 * administrator the role matrix says should not have them — the exact shape of
 * the bug that made Money decorative for two days (0046). The redaction runs
 * through the same `redactMoney` the reasoner uses, so the console and MIRA
 * cannot disagree about what this person may see.
 */
export default async function ClientDetailPage({ params }: { params: { id: string } }) {
  const session = await requireAdmin();

  const supabase = supabaseService();
  const raw = await getClient360(supabase, params.id).catch(() => null);
  if (!raw || !raw.client) notFound();

  const canSeeMoney = session.identity.capabilities.has("client.money");
  const { data, note } = redactMoney(raw as unknown as Record<string, unknown>, canSeeMoney);
  // `getClient360` is typed as possibly-null for the not-found case, which the
  // guard above has already handled. Reading the redacted copy as a plain
  // record keeps that narrowing from being re-litigated on every field.
  const c = data as unknown as Record<string, any>;

  const client = c.client as Record<string, any>;
  const summary = (c.summary ?? {}) as Record<string, any>;
  const plans = (c.maintenance_plans ?? []) as Record<string, any>[];
  // 16.F.32. Present only when a live plan under ANOTHER client record names
  // one of this clients domains, so the ordinary client renders no panel.
  const bundleCoverage = (c.covered_by_bundled_plan ?? []) as Record<string, any>[];
  const lines = (c.service_lines ?? []) as Record<string, any>[];
  const contacts = (c.contacts ?? []) as Record<string, any>[];
  const websites = (c.websites ?? []) as Record<string, any>[];
  const tickets = (c.recent_tickets ?? []) as Record<string, any>[];
  const problems = (c.live_problems ?? []) as Record<string, any>[];

  const active = plans.filter((p) => p.contract_status === "active");

  // `bal_man_hours` is the column on the plan row; `hours_remaining` is what
  // the SUMMARY renames it to. Reading only the latter here summed nothing and
  // reported "—" for a client whose active contract genuinely has 0 left.
  //
  // AND ZERO IS NOT UNKNOWN. `0 || "—"` renders an em dash, which says "no
  // figure on record" when the truth is "none left" — the more urgent of the
  // two, and the one somebody answering a ticket needs. Distinguished
  // explicitly: null only when no active contract carries a balance at all.
  const balances = active
    .map((p) => p.bal_man_hours ?? p.hours_remaining)
    .filter((v) => v != null)
    .map(Number);
  const hoursRemaining = balances.length ? balances.reduce((n, v) => n + v, 0) : null;

  return (
    <>
      <PageHeader
        title={client.name ?? "(unnamed client)"}
        description={
          websites.length
            ? websites.map((w) => w.domain).filter(Boolean).join(" · ")
            : "No website on record."
        }
        actions={
          <Link href="/admin/clients" className="inline-flex items-center gap-1 text-xs text-brand hover:underline">
            <ArrowLeft className="size-3" /> All clients
          </Link>
        }
      />

      {/* The live findings come first, because they OVERRIDE the record and
          somebody looking at this client wants to know the site is down even
          when they came here for something else. */}
      {problems.length > 0 && (
        <Callout tone="danger" icon={<AlertTriangle className="size-4" />} className="mb-4">
          <div className="font-medium">This client&apos;s sites disagree with our records</div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {problems.map((p, i) => (
              <li key={i}>
                <span className="font-mono text-xs">{p.domain}</span> — {p.finding}
              </li>
            ))}
          </ul>
        </Callout>
      )}

      {note && (
        <Callout tone="neutral" className="mb-4">
          {note}
        </Callout>
      )}

      <StatRow>
        <Stat value={active.length} label="active contracts" note={`${plans.length} in total, all years`} />
        <Stat
          value={hoursRemaining ?? "—"}
          label="service credit hours left"
          tone={hoursRemaining === 0 ? "warning" : "neutral"}
          note="Across active contracts. Paid and free credits are the same quantity under two names; each contract below says which it is."
        />
        <Stat value={summary?.services_with_verz?.active_renewal_lines ?? 0} label="live renewal lines" />
        <Stat
          value={whenDate(summary?.services_with_verz?.next_expiry)}
          label="next expiry"
          tone={summary?.services_with_verz?.next_expiry ? "warning" : "neutral"}
        />
      </StatRow>

      {/* ---- Contracts ---- */}
      <Panel
        className="mt-4"
        title="Maintenance contracts"
        count={plans.length}
        description="Laravel keeps one row per renewal year, so a long-standing client has several of which usually exactly one is current. The status is computed rather than left for the reader to work out from dates."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Plan", "Project", "Period", "Status", "Hours", "Credits"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {!plans.length && (
                <tr>
                  <TD colSpan={6} className="py-6 text-center text-muted-foreground">
                    No maintenance contracts on record.
                  </TD>
                </tr>
              )}
              {plans.map((p, i) => (
                <TR key={i}>
                  <TD className="font-medium">{p.plan_type ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{p.project_name ?? "—"}</TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {p.start_date ? whenDate(p.start_date) : "?"} → {p.end_date ? whenDate(p.end_date) : "?"}
                  </TD>
                  <TD>
                    <Badge
                      tone={
                        p.contract_status === "active"
                          ? "success"
                          : p.contract_status === "expired"
                            ? "neutral"
                            : "warning"
                      }
                    >
                      {p.contract_status}
                    </Badge>
                  </TD>
                  <TD className="whitespace-nowrap text-xs tabular">
                    {p.bal_man_hours ?? p.hours_remaining ?? "—"}
                    <span className="text-muted-foreground">
                      {" "}
                      / {p.man_hours ?? p.hours_contracted ?? "—"}
                    </span>
                  </TD>
                  <TD>
                    {p.credit_type ? (
                      <Badge tone={p.credit_type === "paid" ? "brand" : "neutral"} dot={false}>
                        {p.credit_type}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- Covered by someone else's bundle (16.F.32) ---- */}
      {/*
        Rupash, 2026-08-31: *"I can't see the website and client with this info
        (Terumo 13 websites (2026 MT) — 1 Sep 2026 – 31 Aug 2027) as well in my
        backend"* — MIRA could say it and this screen could not, which is the
        worse half: the console is where somebody goes to CHECK what MIRA said.

        The data already arrives here. This page is built on `getClient360`,
        the same function MIRA answers from, so the key was present and simply
        unrendered — the console and the assistant disagreeing about what is on
        file, which is the thing that whole shared-function arrangement exists
        to prevent.

        Rendered ABOVE the renewals table on purpose: it is the context that
        changes how the expired rows below it should be read.
      */}
      {bundleCoverage.length > 0 && (
        <Panel
          className="mt-4"
          title="Covered by a plan filed under another client"
          count={bundleCoverage.length}
          description="A group often renews every site as one bundle, recorded against whichever client record the contract was raised on. This client's own plans can therefore look expired while the sites are still covered. Read from the plan's remarks text, so treat it as a pointer to check rather than as a contract on this record."
        >
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  {["Plan", "Type", "Covers", "Term", "Filed under"].map((h) => (
                    <TH key={h}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>
                {bundleCoverage.map((b, i) => (
                  <TR key={i}>
                    <TD className="text-xs font-medium">{String(b.plan ?? "—")}</TD>
                    <TD className="text-xs text-muted-foreground">{String(b.plan_type ?? "—")}</TD>
                    <TD className="text-xs">
                      {Array.isArray(b.covers_domains) && b.covers_domains.length
                        ? b.covers_domains.join(", ")
                        : "—"}
                    </TD>
                    <TD className="whitespace-nowrap text-xs tabular">
                      {whenDate(b.start_date as string)} → {whenDate(b.end_date as string)}
                    </TD>
                    <TD className="text-xs">
                      {/* Linked, because "filed under another record" is useless
                          without a way to get to that record. */}
                      {b.filed_under_client_id ? (
                        <a className="underline" href={`/admin/clients/${String(b.filed_under_client_id)}`}>
                          {String(b.filed_under_client ?? b.filed_under_client_id)}
                        </a>
                      ) : (
                        String(b.filed_under_client ?? "—")
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      )}

      {/* ---- Renewals ---- */}
      <Panel
        className="mt-4"
        title="Domains, hosting and SSL"
        count={lines.length}
        description="From Lark. A line marked expired is what Lark itself computed from the expiry date, not an inference made here."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Type", "What", "Provider", "Expires", "Status"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {!lines.length && (
                <tr>
                  <TD colSpan={5} className="py-6 text-center text-muted-foreground">
                    No renewal lines on record.
                  </TD>
                </tr>
              )}
              {lines.map((l, i) => (
                <TR key={i}>
                  <TD>
                    <Badge dot={false}>{l.line_type ?? "—"}</Badge>
                  </TD>
                  <TD className="text-xs">{l.description ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{l.provider ?? "—"}</TD>
                  <TD className="whitespace-nowrap text-xs tabular">{whenDate(l.expires_at)}</TD>
                  <TD className="text-xs text-muted-foreground">{l.status ?? "—"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- Contacts ---- */}
      <Panel className="mt-4" title="Contacts" count={contacts.length}>
        <TableWrap flush>
          <Table>
            <TBody>
              {!contacts.length && (
                <tr>
                  <TD className="py-6 text-center text-muted-foreground">No contacts on record.</TD>
                </tr>
              )}
              {contacts.map((p, i) => (
                <TR key={i}>
                  <TD className="font-medium">{p.full_name ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{p.email ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{p.phone ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{p.role ?? ""}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- Tickets ---- */}
      <Panel
        className="mt-4"
        title="Recent tickets"
        count={tickets.length}
        description="From Freshdesk. Resolution is read the same way the sync reads it, so this agrees with what MIRA would say."
      >
        <TableWrap flush>
          <Table>
            <TBody>
              {!tickets.length && (
                <tr>
                  <TD className="py-6 text-center text-muted-foreground">No recent tickets.</TD>
                </tr>
              )}
              {tickets.map((t, i) => (
                <TR key={i}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {whenDate(t.created_at)}
                  </TD>
                  <TD className="text-xs">{t.subject ?? "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{t.status ?? "—"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {websites.length > 0 && (
        <p className="mt-4 flex flex-wrap gap-3 text-xs text-muted-foreground">
          {websites.map((w, i) =>
            w.domain ? (
              <a
                key={i}
                href={`https://${w.domain}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-brand hover:underline"
              >
                {w.domain}
                <ExternalLink className="size-3" />
              </a>
            ) : null
          )}
        </p>
      )}
    </>
  );
}
