"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Plus, Play, Trash2, Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { Input } from "@/components/ui/table";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/section";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { when, whenDate } from "@/lib/ui";

export interface WatchedSite {
  domain: string;
  label: string | null;
  active: boolean;
  forms: Array<{ url: string; label: string | null }> | null;
  created_at: string;
  client_name: string | null;
  last_finding: string | null;
  last_checked_at: string | null;
  mx_ok: boolean | null;
  ns_ok: boolean | null;
  forms_ok: boolean | null;
}

/**
 * The list of sites actually watched, and a box to check any address on demand.
 *
 * Rupash, 2026-08-18: the nightly check should run against a list he supplies,
 * and there should be a text box for a one-off check. Both are here because
 * they are the same question asked at different times, and separating them
 * would invite two implementations of "is this site healthy".
 *
 * THE MANUAL BOX ACCEPTS ANY ADDRESS, watched or not, in the database or not.
 * That is most of its value: a client rings to say their site is down, and the
 * answer arrives before the call ends.
 *
 * A CHECK IS NOT A SILENT OPERATION. It takes seconds, reaches out to somebody
 * else's server, and can come back with bad news — so the result is shown in
 * full, layer by layer, rather than collapsed into a tick. "Site up, mail
 * down" is the answer that matters and it is exactly the one a single verdict
 * cannot express.
 */
export function Watchlist({ sites }: { sites: WatchedSite[] }) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<Record<string, unknown> | null>(null);

  async function checkNow(target: string) {
    if (!target.trim()) return;
    setBusy("check");
    setResult(null);
    try {
      const res = await fetch("/api/admin/site-check-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setResult(json.result);
      if (json.stored === false) {
        // The check ran; storing it did not. Saying so beats showing a result
        // that will not be there tomorrow with no explanation.
        toast.error(`Checked, but the result could not be saved: ${json.storeError}`);
      }
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function addSite() {
    if (!url.trim()) return;
    setBusy("add");
    try {
      const res = await fetch("/api/admin/site-watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", domain: url }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setUrl("");
      router.refresh();
      toast.success(
        `${json.domain} is now watched${json.linkedClient ? " and linked to its client" : ""}. It will be checked on the next nightly run.`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove(domain: string) {
    const ok = await confirmAction({
      title: `Stop watching ${domain}?`,
      confirmLabel: "Stop watching",
      destructive: true,
      consequences: [
        "The nightly check will no longer run against it, so nothing here will notice if it goes down.",
        "Its last result stays on record; only the monitoring stops.",
        "You can add it back at any time.",
      ],
    });
    if (!ok) return;
    setBusy(domain);
    try {
      const res = await fetch("/api/admin/site-watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", domain }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
      toast.success(`${domain} is no longer watched.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const layer = (label: string, value: boolean | null | undefined, detail?: string) => (
    <div className="flex items-center gap-2 text-[13px]">
      <Badge tone={value === true ? "success" : value === false ? "danger" : "neutral"}>
        {value === true ? "ok" : value === false ? "failed" : "not checked"}
      </Badge>
      <span className="font-medium">{label}</span>
      {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
    </div>
  );

  return (
    <>
      <Panel
        className="mb-4"
        title="Check a site now"
        description="Runs the full check — nameservers, A record, mail, certificate, and any forms on the watchlist — against one address. It does not have to be a site we watch, or a client we hold records for."
        bodyClassName="p-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void checkNow(url);
            }}
            placeholder="example.com, or paste the full URL"
            aria-label="Website address to check"
            className="w-full max-w-sm"
          />
          <Button size="sm" disabled={busy !== null || !url.trim()} onClick={() => checkNow(url)}>
            <Play className="size-3.5" />
            {busy === "check" ? "Checking…" : "Check now"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null || !url.trim()}
            onClick={addSite}
            title="Add this address to the nightly watchlist"
          >
            <Plus className="size-3.5" />
            {busy === "add" ? "Adding…" : "Watch nightly"}
          </Button>
        </div>

        {result && (
          <div className="mt-3 flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-3">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <Globe className="size-4 text-muted-foreground" />
              <strong className="text-[13px]">{String(result.domain)}</strong>
              <Badge tone={result.finding === "ok" ? "success" : "danger"}>
                {String(result.finding)}
              </Badge>
            </div>
            {layer("Nameservers", result.ns_ok as boolean | null, (result.ns_records as string[] | null)?.slice(0, 2).join(", "))}
            {layer("A record", result.a_ok as boolean | null, (result.a_records as string[] | null)?.slice(0, 2).join(", "))}
            {layer("Mail (MX)", result.mx_ok as boolean | null, (result.mx_records as string[] | null)?.slice(0, 1).join(", "))}
            {layer(
              "Site responds",
              result.reachable as boolean | null,
              result.http_status ? `HTTP ${result.http_status}` : (result.check_error as string) ?? undefined
            )}
            {layer(
              "Certificate",
              result.cert_valid_to ? (result.cert_days_remaining as number) >= 0 : null,
              result.cert_valid_to
                ? `to ${whenDate(result.cert_valid_to as string)} (${result.cert_days_remaining}d, ${result.cert_issuer ?? "unknown issuer"})`
                : "no certificate read"
            )}
            {layer(
              "Forms",
              result.forms_ok as boolean | null,
              result.form_results
                ? (
                    result.form_results as Array<{
                      url: string;
                      error: string | null;
                      submission?: { attempted: boolean; accepted?: boolean; blockedBy?: string; reason?: string; detail?: string };
                    }>
                  )
                    .map((f) => {
                      // Rendering and submission are two facts and are shown as
                      // two. "Renders, cannot be submitted because of a
                      // reCAPTCHA" is the common case and it is not a failure —
                      // collapsing it into one word would either raise a false
                      // alarm or hide that nothing was actually posted.
                      const rendered = f.error ? f.error : "renders";
                      const sub = f.submission
                        ? f.submission.attempted
                          ? f.submission.accepted
                            ? "submission accepted"
                            : `submission refused — ${f.submission.detail ?? "no reason given"}`
                          : `not submitted — ${f.submission.blockedBy ?? f.submission.reason ?? "not requested"}`
                        : "submission not tested";
                      return `${f.url}: ${rendered}, ${sub}`;
                    })
                    .join(" · ")
                : "none configured for this site"
            )}
          </div>
        )}
      </Panel>

      <Panel
        title="Watched sites"
        count={sites.length}
        description="Only these are checked nightly. Everything else in the database is a record we hold, not a site we monitor."
      >
        {sites.length === 0 ? (
          <div className="p-3">
            <Callout tone="warning">
              <span>
                <strong>Nothing is being watched, so the nightly check does nothing. </strong>
                That is not the same as everything being healthy — add the sites worth knowing about
                using the box above. The old sweep over all 2,179 domains no longer runs.
              </span>
            </Callout>
          </div>
        ) : (
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  {["Site", "Client", "Last result", "Mail", "Forms", "Checked", ""].map((h, i) => (
                    <TH key={h || i}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>
                {sites.map((s) => (
                  <TR key={s.domain}>
                    <TD className="font-medium">
                      {s.domain}
                      {s.label && <span className="ml-2 text-xs text-muted-foreground">{s.label}</span>}
                    </TD>
                    <TD className="text-xs text-muted-foreground">{s.client_name ?? "—"}</TD>
                    <TD className="whitespace-nowrap">
                      {s.last_finding ? (
                        <Badge tone={s.last_finding === "ok" ? "success" : "danger"}>{s.last_finding}</Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">never checked</span>
                      )}
                    </TD>
                    <TD>
                      <Badge tone={s.mx_ok === true ? "success" : s.mx_ok === false ? "danger" : "neutral"}>
                        {s.mx_ok === true ? "ok" : s.mx_ok === false ? "no MX" : "—"}
                      </Badge>
                    </TD>
                    <TD className="text-xs text-muted-foreground">
                      {s.forms?.length ? `${s.forms.length} watched` : "default"}
                      {s.forms_ok === false && <span className="ml-1 text-danger">failing</span>}
                    </TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {s.last_checked_at ? when(s.last_checked_at) : "—"}
                    </TD>
                    <TD className="whitespace-nowrap text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() => checkNow(s.domain)}
                      >
                        <Play className="size-3.5" /> Check
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        disabled={busy === s.domain}
                        onClick={() => remove(s.domain)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>
    </>
  );
}

/** Shown when 0068 has not been applied yet, instead of an error. */
export function WatchlistPending() {
  return (
    <Panel className="mb-4" title="Watched sites" bodyClassName="p-3">
      <EmptyState
        title="The watchlist table does not exist yet"
        description={
          <>
            Migration <code>0068_site_watchlist.sql</code> has not been applied. Until it runs, the
            nightly check has no list to work from and this screen shows the findings from the old
            sweep. Apply it with <code>npx supabase db push --linked</code>.
          </>
        }
      />
    </Panel>
  );
}
