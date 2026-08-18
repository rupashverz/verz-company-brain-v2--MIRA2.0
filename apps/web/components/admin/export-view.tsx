"use client";

import * as React from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

/**
 * Export exactly what this screen is showing.
 *
 * WHY IT SENDS IDS RATHER THAN A QUERY. "Export the filtered view" is the
 * obvious feature and the obvious implementation is wrong: teach the export
 * endpoint to re-apply the screen's search and filters, and there are now two
 * implementations of "which rows match". They drift, and when they do the file
 * quietly disagrees with the screen — the worst version of this bug, because
 * a spreadsheet looks authoritative. This repo has paid for that shape four
 * times, most recently the day before this was written.
 *
 * So the screen sends the ids it already resolved. The file cannot disagree
 * with the list, because the list is where the matching happened.
 *
 * THE COUNT IS IN THE LABEL, always. "Export" is a promise about an unknown
 * quantity; "Export 47" is a statement you can check against the table in
 * front of you before you press it — and it is what makes an accidental
 * whole-list export visible before rather than after.
 */
export function ExportView({
  table,
  ids,
  label = "Export",
  disabledReason,
}: {
  /** Must be one of the export endpoint's allowlisted tables. */
  table: string;
  /** The rows currently matched — every match, not just the visible page. */
  ids: string[];
  label?: string;
  /** Shown instead of exporting, when the screen knows this cannot work. */
  disabledReason?: string;
}) {
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);

  async function run(format: "csv" | "json") {
    if (disabledReason) {
      toast.error(disabledReason);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ table, format, ids }),
      });

      if (!res.ok) {
        // The endpoint's refusals are all worth reading rather than
        // flattening into "export failed": the step-up challenge, the hourly
        // throttle, the 5,000-row ceiling and the no-audit-no-export rule each
        // tell you a different thing to do next.
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        res.headers
          .get("Content-Disposition")
          ?.match(/filename="([^"]+)"/)?.[1] ?? `${table}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoked on the next tick rather than immediately: revoking before the
      // browser has started reading the blob cancels the download in Firefox.
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      toast.success(`${ids.length.toLocaleString()} rows exported. This was recorded in the audit log.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-1">
      <Button
        size="sm"
        variant="outline"
        disabled={busy || ids.length === 0}
        onClick={() => run("csv")}
        title={
          disabledReason ??
          "Exports the rows currently matched, not just this page. Needs a recent two-factor check, is rate limited, and is recorded in the audit log."
        }
      >
        <Download className="size-3.5" />
        {busy ? "Exporting…" : `${label} ${ids.length.toLocaleString()}`}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || ids.length === 0}
        onClick={() => run("json")}
        title="Same rows, as JSON"
        className="text-muted-foreground"
      >
        JSON
      </Button>
    </div>
  );
}
