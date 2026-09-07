"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * One form found on a page, as the scan describes it.
 *
 * The id is deliberately not what a person reads first. `cf7:21580` and
 * `cf7:21590` are equally meaningless on a screen, and choosing between them
 * by number is how the wrong one gets picked confidently. The words on the
 * submit button, the nearest heading and the field names are what somebody
 * recognises from having looked at the site.
 */
export interface ScannedForm {
  index: number;
  ref: string;
  refSource: string;
  identified: boolean;
  fieldCount: number;
  fields: string[];
  submitText: string | null;
  nearestHeading: string | null;
  isAutoChoice: boolean;
}

export interface ScanResult {
  forms: ScannedForm[];
  error?: string | null;
  blocked?: boolean;
}

async function scanViaApi(url: string): Promise<ScanResult> {
  const res = await fetch("/api/admin/site-forms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return { forms: json.forms ?? [], error: json.error ?? null, blocked: json.blocked === true };
}

/**
 * WHICH FORM ON THIS PAGE.
 *
 * ── WHY THE SCREEN ASKS INSTEAD OF A PERSON LOOKING IT UP ─────────────────
 *
 * A URL is not a form. `seo.verzdesign.com` carries two Contact Form 7 forms
 * on its homepage and three on `/contact-us/`, and on 2026-09-03 the two check
 * methods returned OPPOSITE verdicts for the same URL because nothing recorded
 * which form either of them had filled.
 *
 * The first fix recorded what was submitted, which answers "what did you do"
 * and left the harder half to a conversation: somebody still had to open
 * wp-admin, find the ids, and say which one is the enquiry form. Rupash's
 * correction, 2026-09-07: *"system should check and show the Form ID which
 * Admin can select if the page has more than one form"*.
 *
 * ── ON DEMAND, NOT ON OPEN ────────────────────────────────────────────────
 *
 * Scanning is an outbound request to a client's website. Opening this dialog
 * to fix a typo in a label should not hit three of them.
 *
 * ── `scan` IS INJECTABLE, AND THAT IS NOT OVER-ENGINEERING ────────────────
 *
 * Every screen worth looking at lives behind Supabase magic-link auth, and a
 * server-minted link cannot sign a browser in (PKCE needs a `code_verifier`
 * the browser stored itself). `/design/tables` already exists for exactly this
 * reason. Taking the scanner as a prop lets this component be rendered against
 * fixtures in that harness, which is the difference between having looked at
 * it and assuming it is fine.
 */
export function FormPicker({
  url,
  value,
  onChange,
  scan = scanViaApi,
}: {
  url: string;
  value: string;
  onChange: (ref: string) => void;
  scan?: (url: string) => Promise<ScanResult>;
}) {
  const [state, setState] = React.useState<{ loading?: boolean } & Partial<ScanResult>>({});
  const trimmed = url.trim();

  // The result belongs to the URL it came from. Without this, editing the
  // address after a scan would leave one page's forms offered under another's
  // name -- and the saved answer would be a form that is not on that page.
  const scannedFor = React.useRef<string>("");
  React.useEffect(() => {
    if (scannedFor.current && scannedFor.current !== trimmed) {
      scannedFor.current = "";
      setState({});
    }
  }, [trimmed]);

  if (!trimmed) return null;

  async function run() {
    setState({ loading: true });
    try {
      const r = await scan(trimmed);
      scannedFor.current = trimmed;
      setState(r);
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  const forms = state.forms ?? [];
  const describe = (f: ScannedForm) =>
    [
      f.submitText ? `"${f.submitText}"` : null,
      f.nearestHeading ? `under "${f.nearestHeading}"` : null,
      `${f.fieldCount} field${f.fieldCount === 1 ? "" : "s"}`,
      f.ref,
      f.isAutoChoice ? "— chosen automatically today" : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="flex flex-col gap-1.5 border-t pt-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="shrink-0 text-muted-foreground">Which form:</span>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Which form on this page to check"
          className="min-w-0 flex-1 rounded border bg-background px-1.5 py-1 text-xs"
        >
          <option value="">Choose automatically</option>
          {forms.map((f) => (
            <option key={f.ref} value={f.ref}>
              {describe(f)}
            </option>
          ))}
          {/* A choice saved earlier must stay selectable even before a scan,
              or simply opening this dialog would reset it to automatic. */}
          {value && !forms.some((f) => f.ref === value) && (
            <option value={value}>{value} (saved earlier)</option>
          )}
        </select>
        <Button size="sm" variant="outline" className="shrink-0" disabled={state.loading} onClick={run}>
          <Search className="size-3.5" />
          {state.loading ? "Looking…" : "Find forms"}
        </Button>
      </div>

      {state.error && <p className="text-xs text-warning-foreground">{state.error}</p>}

      {/* NOT shown when the page was blocked. Seeing this rendered caught it:
          the blocked row said "probably a block or cached page" and then,
          underneath, "No forms found on that page" -- asserting as fact the
          very thing the line above says we could not establish. That is the
          same conflation the nightly check had on 2026-09-06, when a 12 KB
          interstitial was reported as two clients' contact forms being broken.
          A page we were not served says nothing about the forms on it. */}
      {state.forms && !state.blocked && (
        <p className="text-xs text-muted-foreground">
          {forms.length === 0
            ? "No forms found on that page."
            : forms.length === 1
              ? "One form on this page, so the automatic choice is the only choice."
              : `${forms.length} forms on this page — pick the enquiry form, or leave it automatic.`}
        </p>
      )}
    </div>
  );
}
