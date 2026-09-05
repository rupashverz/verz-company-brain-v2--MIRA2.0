"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Play, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { EmptyState } from "@/components/ui/section";
import { useToast } from "@/components/ui/toast";
import { when } from "@/lib/ui";

export interface ConfiguredForm {
  url: string;
  label: string | null;
  submit?: boolean;
  method?: string;
}

export interface FormRun {
  id: string;
  form_url: string;
  checked_at: string;
  checked_scope: string | null;
  loaded: boolean | null;
  has_form: boolean | null;
  error: string | null;
  submit_attempted: boolean | null;
  submit_accepted: boolean | null;
  submit_detail: string | null;
  confident: boolean | null;
  recipient: string | null;
  via: string | null;
  method: string | null;
  // R39. Which form this run actually submitted, out of how many were on
  // the page. Null on every row written before migration 0202, which is why
  // the cell renders a dash rather than pretending to know.
  form_ref: string | null;
  form_ref_source: string | null;
  forms_on_page: number | null;
  form_chosen_by: string | null;
  form_ref_missed: boolean | null;
  check_ref: string | null;
  // R40. Where the test enquiry was found in the monitoring mailbox.
  // mail_checked_at null means the mailbox has not been looked in yet,
  // which is NOT the same as the message not arriving.
  mail_folder: string | null;
  mail_arrived_at: string | null;
  mail_checked_at: string | null;
}

/**
 * Each configured form, testable on its own, with its own history.
 *
 * ONE FORM AT A TIME IS THE POINT. The whole-site button re-runs DNS, TLS and
 * every other form to answer a question about one of them — and each of those
 * other submissions lands in a real client's inbox. Somebody fixing one form
 * should be able to retest that form.
 *
 * HISTORY IS PER FORM because that is the thing that breaks and gets fixed. A
 * site with a healthy contact page and a dead careers form has a site-level
 * history that reads "mixed" forever and never says which.
 */
export function FormsPanel({
  domain,
  forms,
  runsByForm,
}: {
  domain: string;
  forms: ConfiguredForm[];
  runsByForm: Record<string, FormRun[]>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<Set<string>>(new Set());

  function toggle(url: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  }

  async function testOne(url: string) {
    setBusy(url);
    try {
      const res = await fetch("/api/admin/site-check-form", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, formUrl: url }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);

      const r = json.result;
      const sub = r?.submission;
      if (!r?.loaded) toast.error(`The page did not load: ${r?.error ?? "no response"}`);
      else if (!sub || sub.attempted === false) toast.success(`Renders. Not submitted — ${sub?.reason ?? "not requested"}.`);
      else if (sub.accepted) toast.success(sub.detail ?? "Submitted and accepted.");
      else toast.error(sub.detail ?? "The submission was refused.");

      // Open this form's history so the run just made is visible without
      // hunting for it.
      setOpen((prev) => new Set(prev).add(url));
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!forms.length) {
    return (
      <Panel className="mb-4" title="Forms" bodyClassName="p-3">
        <EmptyState
          title="No forms configured on this site"
          description="Add them from the Site health list — the Add forms button on this site's row. Until then the site is watched for DNS, mail and uptime, but no form is tested."
        />
      </Panel>
    );
  }

  return (
    <Panel
      className="mb-4"
      title="Forms"
      count={forms.length}
      description="Each form configured on this site. Test one on its own, or use Check on the Site health list to run them all."
      bodyClassName="p-0"
    >
      <div className="flex flex-col divide-y">
        {forms.map((f) => {
          const runs = runsByForm[f.url] ?? [];
          const last = runs[0];
          const isOpen = open.has(f.url);
          return (
            <div key={f.url} className="flex flex-col gap-2 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium">{f.label || "Untitled form"}</span>
                    {f.submit ? (
                      <Badge tone="brand" dot={false}>
                        submission tested
                      </Badge>
                    ) : (
                      <Badge tone="neutral" dot={false}>
                        renders only
                      </Badge>
                    )}
                    {f.method === "browser" && (
                      <Badge tone="neutral" dot={false}>
                        real browser
                      </Badge>
                    )}
                  </div>
                  <a
                    href={f.url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate text-xs text-muted-foreground hover:text-brand hover:underline"
                  >
                    {f.url}
                  </a>
                  {last && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Verdict run={last} />
                      <span className="text-muted-foreground">{when(last.checked_at)}</span>
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => testOne(f.url)}>
                    <Play className="size-3.5" />
                    {busy === f.url ? "Testing…" : "Test this form"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => toggle(f.url)}>
                    {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    {runs.length} check{runs.length === 1 ? "" : "s"}
                  </Button>
                </div>
              </div>

              {isOpen && (
                <div className="mt-1">
                  {!runs.length ? (
                    <p className="px-1 py-2 text-xs text-muted-foreground">
                      No history for this form yet. Test it, or wait for tonight&rsquo;s run at 03:30 SGT.
                    </p>
                  ) : (
                    <TableWrap flush>
                      <Table>
                        <THead>
                          <tr>
                            {["When", "Result", "Which form", "What happened", "How"].map((h) => (
                              <TH key={h}>{h}</TH>
                            ))}
                          </tr>
                        </THead>
                        <TBody>
                          {runs.map((r) => (
                            <TR key={r.id}>
                              <TD className="whitespace-nowrap text-xs tabular">{when(r.checked_at)}</TD>
                              <TD>
                                <Verdict run={r} />
                              </TD>
                              <TD className="whitespace-nowrap text-xs">
                                <WhichForm run={r} />
                              </TD>
                              <TD className="text-xs text-muted-foreground">
                                {r.error ?? r.submit_detail ?? (r.has_form ? "renders" : "no form found")}
                                {r.recipient && (
                                  <span className="block text-muted-foreground/80">to {r.recipient}</span>
                                )}
                                <MailArrival run={r} />
                              </TD>
                              <TD className="whitespace-nowrap text-xs text-muted-foreground">
                                {r.checked_scope ?? "—"}
                                {r.via ? ` · ${r.via}` : ""}
                              </TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </TableWrap>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/**
 * FOUR STATES, NEVER TWO. A form that renders but was not submitted is not a
 * pass and is not a failure — collapsing it into either is how a CAPTCHA-
 * protected form reads as broken every night, or how an untested one reads as
 * healthy.
 */
/**
 * WHICH FORM THIS RUN SUBMITTED — the column that makes two verdicts on one
 * URL comparable.
 *
 * The night browser mode was switched on for one form, the two methods
 * disagreed on the same URL and neither could be believed, because that page
 * carries three Contact Form 7 forms and nothing recorded which one was
 * filled. This cell is that record.
 *
 * "1 of 3" is not decoration: on a single-form page the ref is uninteresting,
 * and on a three-form page it is the whole difference between a comparable
 * verdict and an uninterpretable one.
 */
function WhichForm({ run }: { run: FormRun }) {
  if (!run.form_ref) {
    return (
      <span className="text-muted-foreground/70" title="Recorded from migration 0202 onward; this run predates it, or submitted nothing.">
        &mdash;
      </span>
    );
  }
  const total = run.forms_on_page ?? null;
  return (
    <span className="block">
      <span className="tabular" title={run.form_ref_source ?? undefined}>
        {run.form_ref}
      </span>
      {total !== null && total > 1 && (
        <span className="block text-muted-foreground/80">
          1 of {total} on the page
          {run.form_chosen_by === "selector" ? " · named by the watchlist" : " · chosen automatically"}
        </span>
      )}
      {run.form_ref_missed === true && (
        <span className="block text-amber-600 dark:text-amber-500">
          the named form was not on the page
        </span>
      )}
    </span>
  );
}

/**
 * R40 — whether the enquiry reached a mailbox a person reads.
 *
 * Everything above this line proves the SITE sent the message. Between that
 * and somebody reading it sit an SMTP relay, SPF/DKIM alignment, a spam
 * folder and possibly an abandoned mailbox.
 *
 * THREE STATES AND A FOURTH THAT IS NOT ONE. Inbox, spam and never-arrived
 * are three different problems; "not looked at yet" is not a verdict and
 * renders as nothing at all, because a row whose mailbox has not been
 * searched must not read like a row where nothing was found. Spam is called
 * out in words rather than left as a folder name: it is the failure most
 * likely to be quietly true, and the only one nobody can see by looking at
 * the website.
 */
function MailArrival({ run }: { run: FormRun }) {
  if (!run.mail_checked_at) return null;
  if (run.mail_folder === "inbox") {
    return <span className="block text-muted-foreground/80">the email arrived in the mailbox</span>;
  }
  if (run.mail_folder === "spam") {
    return (
      <span className="block text-amber-600 dark:text-amber-500">
        the email went to SPAM &mdash; enquiries from this form reach nobody
      </span>
    );
  }
  return (
    <span className="block text-red-600 dark:text-red-500">
      the site sent it, but no email carrying the reference arrived
    </span>
  );
}

function Verdict({ run }: { run: FormRun }) {
  if (run.loaded === false) return <Badge tone="danger">page failed</Badge>;
  if (run.has_form === false) return <Badge tone="danger">no form on page</Badge>;
  if (run.submit_attempted === true && run.submit_accepted === true) {
    return <Badge tone="success">{run.confident === false ? "accepted (unproven)" : "sent"}</Badge>;
  }
  if (run.submit_attempted === true && run.submit_accepted === false) return <Badge tone="danger">refused</Badge>;
  return <Badge tone="neutral">renders, not submitted</Badge>;
}
