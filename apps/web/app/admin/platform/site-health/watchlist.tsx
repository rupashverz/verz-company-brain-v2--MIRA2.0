"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Plus, Play, Trash2, Globe, Pencil, X, ShieldCheck, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { Input } from "@/components/ui/table";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/section";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { when, whenDate } from "@/lib/ui";
import { FormPicker } from "@/components/site-health/form-picker";

export interface WatchedSite {
  domain: string;
  label: string | null;
  active: boolean;
  forms: Array<{ url: string; label: string | null; submit?: boolean; method?: string; ref?: string | null }> | null;
  created_at: string;
  client_name: string | null;
  last_finding: string | null;
  last_checked_at: string | null;
  mx_ok: boolean | null;
  ns_ok: boolean | null;
  forms_ok: boolean | null;
}

interface FormDraftRow {
  url: string;
  label: string;
  submit: boolean;
  method: "post" | "browser";
  // WHICH form on that page. Empty means "choose automatically", which is the
  // right default and the only answer a single-form page needs.
  ref: string;
}

interface InspectResult {
  detection: {
    ok: boolean;
    label: string;
    cms: string;
    confidence: string;
    evidence: string[];
    formPlugins: Array<{ key: string; label: string }>;
    captcha: string | null;
    strategy: { canExempt: boolean; note: string };
    error?: string;
  };
  exemption: {
    ok: boolean;
    stage: string;
    detail?: string;
    warning?: string | null;
    plugin?: string | null;
    ipLocked?: boolean;
  };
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
export function Watchlist({
  sites,
  submitTesting,
}: {
  sites: WatchedSite[];
  /** Read once on the server so the editor can state the truth rather than a
   * generic reminder. Booleans and DOMAINS only — never a secret: this is a
   * client component and its props ship to the browser. */
  submitTesting: { on: boolean; email: string | null; hasSecret: boolean; keyedDomains: string[] };
}) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<Record<string, unknown> | null>(null);
  const [editingDomain, setEditingDomain] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<FormDraftRow[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [inspection, setInspection] = React.useState<InspectResult | null>(null);
  const [inspecting, setInspecting] = React.useState(false);
  const [newKey, setNewKey] = React.useState<{ snippet: string; rotated: boolean } | null>(null);
  const [keying, setKeying] = React.useState(false);

  /**
   * Mint this site's own monitoring key.
   *
   * Shown once and never fetched again — an endpoint that hands back an
   * existing key on request is a far larger target than one that only mints a
   * new one. Losing it costs one rotation, which is the same single paste the
   * first key needed.
   */
  async function generateKey(domain: string) {
    const ok = await confirmAction({
      title: `Generate a monitoring key for ${domain}?`,
      body: "You will see it once, to paste into that site's wp-config.php. It is not retrievable afterwards — losing it just means generating another.",
      confirmLabel: "Generate",
      consequences: [
        "If this site already has a key, the old one stops working the moment its wp-config is updated to the new value.",
      ],
    });
    if (!ok) return;

    setKeying(true);
    setNewKey(null);
    try {
      const res = await fetch("/api/admin/site-monitor-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setNewKey({ snippet: json.snippet, rotated: json.rotated });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setKeying(false);
    }
  }

  /**
   * Ask the site itself what it is and whether the exemption works there.
   * Deliberately never called automatically on dialog open: it is two outbound
   * requests to a client's server, and a screen that quietly probes every site
   * it renders is a screen nobody can reason about.
   */
  async function inspectSite(domain: string) {
    setInspecting(true);
    setInspection(null);
    try {
      const res = await fetch("/api/admin/site-inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: domain }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setInspection(json);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setInspecting(false);
    }
  }

  function openFormsEditor(site: WatchedSite) {
    setDraft(
      (site.forms ?? []).map((f) => ({
        url: f.url,
        label: f.label ?? "",
        submit: f.submit === true,
        method: f.method === "browser" ? "browser" : "post",
        ref: f.ref ?? "",
      }))
    );
    // Cleared, not carried over: a result from the previous site rendered
    // under this one's name would be worse than showing nothing — and a KEY
    // shown under the wrong domain would be pasted into the wrong wp-config.
    setInspection(null);
    setNewKey(null);
    setEditingDomain(site.domain);
  }

  async function saveForms() {
    if (!editingDomain) return;
    setSaving(true);
    try {
      const forms = draft
        .map((f) => ({
          url: f.url.trim(),
          label: f.label.trim() || null,
          submit: f.submit,
          method: f.method,
          ref: f.ref.trim() || null,
        }))
        .filter((f) => f.url.length > 0);
      const res = await fetch("/api/admin/site-watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", domain: editingDomain, forms }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      toast.success(
        forms.length
          ? `${forms.length} form${forms.length === 1 ? "" : "s"} saved for ${editingDomain}.`
          : `Forms cleared for ${editingDomain} — nothing will be checked there.`
      );
      setEditingDomain(null);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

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

      // Identify the platform on the way in, so the person adding a site is
      // told what it runs and what that means for form testing at the moment
      // they are thinking about it — rather than discovering weeks later, from
      // a nightly "not submitted", that this one was never testable.
      void inspectSite(json.domain);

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
            placeholder="example.com, or example.com/subfolder for a WordPress in a subdirectory"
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
          <Button
            size="sm"
            variant="ghost"
            disabled={inspecting || !url.trim()}
            onClick={() => inspectSite(url)}
            title="Identify the platform and check whether forms here can be submitted"
          >
            <ShieldCheck className="size-3.5" />
            {inspecting ? "Identifying…" : "Identify platform"}
          </Button>
        </div>

        {/* Shown here as well as in the forms editor, because this is where a
            site is first typed in and where "can this even be tested" is
            cheapest to answer. */}
        {inspection && !editingDomain && (
          <div className="mt-3 flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={inspection.detection.confidence === "confirmed" ? "success" : "neutral"}>
                {inspection.detection.label}
              </Badge>
              <span className="text-muted-foreground">
                {inspection.detection.confidence === "confirmed"
                  ? "confirmed"
                  : inspection.detection.confidence === "likely"
                    ? "likely — worth a human glance"
                    : "not recognised"}
              </span>
              {inspection.detection.captcha && <Badge tone="warning">{inspection.detection.captcha}</Badge>}
              {inspection.detection.formPlugins.map((p) => (
                <Badge key={p.key} tone="neutral">
                  {p.label}
                </Badge>
              ))}
            </div>
            {inspection.detection.evidence?.length > 0 && (
              <p className="text-muted-foreground">
                Detected from: {inspection.detection.evidence.join(", ")}
              </p>
            )}
            <p className={inspection.exemption.ok ? "text-success-foreground" : "text-muted-foreground"}>
              {inspection.exemption.ok
                ? inspection.exemption.warning ?? "The monitoring exemption is installed and working here."
                : inspection.exemption.detail ?? inspection.detection.strategy.note}
            </p>
          </div>
        )}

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
                {/* Named here because the forms editor lives in a table cell
                    that does not exist until the first site is added — so
                    "where do I put the form URLs" has no visible answer on an
                    empty screen. */}
                <br />
                Once a site is on the list, its row has an <strong>Add forms</strong> button — that is
                where contact page URLs go, and nothing is submitted until one is added there.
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
                      {/* The site name is the way into its history — the
                          convention every other list in this console uses. */}
                      <a
                        href={`/admin/platform/site-health/detail?site=${encodeURIComponent(s.domain)}`}
                        className="hover:text-brand hover:underline"
                        title="Every check ever run against this site"
                      >
                        {s.domain}
                      </a>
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
                    <TD className="text-xs">
                      {/* A REAL BUTTON, not a link-coloured word in a cell. This
                          is the primary action on the screen — a watched site
                          with no forms configured submits nothing — and it was
                          previously a pencil icon next to grey text, which read
                          as a label rather than a control. */}
                      <Button
                        size="sm"
                        variant={s.forms?.length ? "ghost" : "outline"}
                        onClick={() => openFormsEditor(s)}
                        title="Add or edit the forms checked on this site"
                      >
                        <Pencil className="size-3" />
                        {/* No default: an unconfigured site has NOTHING checked,
                            not "the site's own contact page" — full-check.mjs
                            has no such fallback despite an older comment
                            elsewhere implying one. */}
                        {s.forms?.length
                          ? `${s.forms.length} form${s.forms.length === 1 ? "" : "s"}`
                          : "Add forms"}
                      </Button>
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

      <DialogPrimitive.Root open={editingDomain !== null} onOpenChange={(open) => !open && setEditingDomain(null)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-foreground/30 backdrop-blur-[1px]" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-[71] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-card p-4 shadow-xl animate-fade-in">
            <DialogPrimitive.Title className="font-display text-sm font-semibold">
              Forms checked on {editingDomain}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              Each address needs its own contact/enquiry page. Where a page carries more than one
              form, press <b>Find forms</b> and pick the one that matters — every check records
              which form it submitted, so a verdict only means something when both agree which form
              is meant. Leave the list empty and nothing is checked here; that is a real answer for
              a site with no form, not a gap.
            </DialogPrimitive.Description>

            <div className="mt-3 flex flex-col gap-2">
              {draft.map((row, i) => (
                <div key={i} className="flex flex-col gap-1.5 rounded-md border p-2">
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={row.url}
                      onChange={(e) =>
                        setDraft((d) => d.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))
                      }
                      placeholder="https://example.com/contact"
                      aria-label="Form page URL"
                      className="min-w-0 flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:text-danger"
                      aria-label="Remove this form"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    <Input
                      value={row.label}
                      onChange={(e) =>
                        setDraft((d) => d.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))
                      }
                      placeholder="Label (optional) — e.g. Contact"
                      aria-label="Form label"
                      className="min-w-0 flex-1 text-xs"
                    />
                    <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={row.submit}
                        onChange={(e) =>
                          setDraft((d) => d.map((r, j) => (j === i ? { ...r, submit: e.target.checked } : r)))
                        }
                        className="accent-brand"
                      />
                      Test submission
                    </label>
                  </div>

                  <FormPicker
                    url={row.url}
                    value={row.ref}
                    onChange={(ref) => setDraft((d) => d.map((r, j) => (j === i ? { ...r, ref } : r)))}
                  />

                  {/* Only shown once submission is on — the method is
                      meaningless for a render-only check, and an always-visible
                      control implies a choice that is not being made. */}
                  {row.submit && (
                    <div className="flex flex-wrap items-center gap-2 border-t pt-1.5 text-xs">
                      <span className="text-muted-foreground">How:</span>
                      {(
                        [
                          ["post", "Direct POST", "Fast, runs now. Tests the handler and the mail send."],
                          ["browser", "Real browser", "Also catches broken page JS. Needs the VPS."],
                        ] as const
                      ).map(([value, label, hint]) => (
                        <label key={value} className="flex items-center gap-1" title={hint}>
                          <input
                            type="radio"
                            name={`method-${i}`}
                            checked={row.method === value}
                            onChange={() =>
                              setDraft((d) => d.map((r, j) => (j === i ? { ...r, method: value } : r)))
                            }
                            className="accent-brand"
                          />
                          {label}
                        </label>
                      ))}
                      {row.method === "browser" && (
                        <span className="text-warning-foreground">runs only where Chromium is installed</span>
                      )}
                    </div>
                  )}
                </div>
              ))}

              <Button
                size="sm"
                variant="outline"
                className="self-start"
                onClick={() => setDraft((d) => [...d, { url: "", label: "", submit: false, method: "post", ref: "" }])}
              >
                <Plus className="size-3.5" /> Add a form
              </Button>
            </div>

            {/* The truth, not a generic reminder — read once on the server so
                this can say what will actually happen rather than what might. */}
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              {submitTesting.on && submitTesting.email ? (
                <>
                  Submission testing is <strong className="text-foreground">on</strong>: any form
                  checked here <strong className="text-foreground">and marked &ldquo;Test submission&rdquo;</strong>{" "}
                  gets a real message posted to it on every check, landing wherever that site&rsquo;s own
                  form normally delivers — not to us. Test messages say &ldquo;automated health check,
                  please ignore&rdquo; and use {submitTesting.email}.
                </>
              ) : (
                <>
                  Submission testing is <strong className="text-foreground">off</strong> — checking
                  &ldquo;Test submission&rdquo; here records the intent, but nothing will actually be
                  posted until both <code>SITE_CHECK_SUBMIT_FORMS</code> is turned on and a test email is
                  set at{" "}
                  <a href="/admin/platform/settings" className="text-brand hover:underline">
                    Platform → Settings
                  </a>
                  . Rendering is still checked either way.
                </>
              )}
            </p>

            {/* CAPTCHA is the thing that decides whether any of this works on a
                real client site, so it is stated here rather than left to be
                discovered from a nightly "not submitted" result. */}
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {editingDomain && submitTesting.keyedDomains.includes(editingDomain) ? (
                <>
                  This site <strong className="text-foreground">has its own monitoring key</strong>, so a
                  form behind reCAPTCHA, hCaptcha or Turnstile can be submitted — provided the Verz
                  mu-plugin is installed there with the matching value. Use{" "}
                  <em>Check this site&rsquo;s setup</em> below to confirm it rather than assume it.
                </>
              ) : (
                <>
                  This site has <strong className="text-foreground">no monitoring key yet</strong>, so any
                  form behind a CAPTCHA is reported as protected and skipped rather than submitted —
                  which is not counted as a failure. Press <em>Generate key</em> below, paste it into
                  that site&rsquo;s <code>wp-config.php</code> alongside{" "}
                  <code>verz-health-check.php</code>, and protected forms become testable.
                </>
              )}
            </p>

            {/* PROVE IT, DO NOT CLAIM IT. Everything above this line describes
                what is configured; this asks the site itself. */}
            <div className="mt-3 rounded-md border bg-muted/30 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={inspecting || !editingDomain}
                  onClick={() => editingDomain && inspectSite(editingDomain)}
                >
                  <ShieldCheck className="size-3.5" />
                  {inspecting ? "Checking the site…" : "Check this site's setup"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={keying || !editingDomain}
                  onClick={() => editingDomain && generateKey(editingDomain)}
                  title="Mint this site's own monitoring key"
                >
                  <KeyRound className="size-3.5" />
                  {keying ? "Generating…" : "Generate key"}
                </Button>
                <span className="text-xs text-muted-foreground">
                  Identifies the platform and confirms the exemption really works.
                </span>
              </div>

              {newKey && (
                <div className="mt-2 flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning-muted p-2">
                  <p className="text-xs font-medium">
                    {newKey.rotated ? "New key generated — the old one is now invalid." : "Key generated."}{" "}
                    Paste this into <code>wp-config.php</code> on {editingDomain}, above the
                    &ldquo;stop editing&rdquo; line. <strong>Shown once.</strong>
                  </p>
                  {/* Selectable and wrapping: this gets copied by hand into a
                      file on another server, so it must never be truncated. */}
                  <code className="block select-all break-all rounded bg-card p-2 text-[11px] leading-relaxed">
                    {newKey.snippet}
                  </code>
                  <p className="text-xs text-muted-foreground">
                    It goes nowhere else — not Vercel, not GitHub, not <code>.env.local</code>. The
                    console and the nightly run both read it from the database.
                  </p>
                </div>
              )}

              {inspection && (
                <div className="mt-2 flex flex-col gap-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={inspection.detection.confidence === "confirmed" ? "success" : "neutral"}>
                      {inspection.detection.label}
                    </Badge>
                    <span className="text-muted-foreground">
                      {inspection.detection.confidence === "confirmed"
                        ? "confirmed"
                        : inspection.detection.confidence === "likely"
                          ? "likely — worth a human glance"
                          : "not recognised"}
                    </span>
                    {inspection.detection.captcha && (
                      <Badge tone="warning">{inspection.detection.captcha}</Badge>
                    )}
                    {inspection.detection.formPlugins.map((p) => (
                      <Badge key={p.key} tone="neutral">
                        {p.label}
                      </Badge>
                    ))}
                  </div>

                  {inspection.detection.evidence?.length > 0 && (
                    // The evidence is shown so a wrong answer can be argued
                    // with, rather than taken on trust.
                    <p className="text-muted-foreground">
                      Detected from: {inspection.detection.evidence.join(", ")}
                    </p>
                  )}

                  {/* Three outcomes, never two: ready, ready-but-incomplete,
                      and not ready. The middle one is the one a boolean would
                      lose, and it is the common case. */}
                  {inspection.exemption.ok ? (
                    inspection.exemption.warning ? (
                      <p className="text-warning-foreground">
                        <strong>Partly ready.</strong> {inspection.exemption.warning}
                      </p>
                    ) : (
                      <p className="text-success-foreground">
                        <strong>Ready.</strong> The plugin is installed, recognises this system&rsquo;s
                        key, and covers this site&rsquo;s form plugin
                        {inspection.exemption.ipLocked ? ", with an IP allowlist in place" : ""}. A
                        protected form here can be submitted.
                      </p>
                    )
                  ) : (
                    <p className="text-danger">
                      <strong>Not ready.</strong>{" "}
                      {inspection.exemption.detail ?? "The exemption could not be confirmed."}
                    </p>
                  )}

                  {!inspection.detection.strategy.canExempt && (
                    <p className="text-muted-foreground">{inspection.detection.strategy.note}</p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditingDomain(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={saving} onClick={saveForms}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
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
