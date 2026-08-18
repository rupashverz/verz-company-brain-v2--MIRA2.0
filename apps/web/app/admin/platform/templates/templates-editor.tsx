"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Send, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { fillTemplate } from "@/lib/templates";
import { whenDate } from "@/lib/ui";

export interface TemplateRow {
  key: string;
  name: string;
  description: string | null;
  channel: string;
  subject: string | null;
  body: string;
  variables: string[];
  enabled: boolean;
  updated_at: string;
  updated_by_name: string | null;
}

/**
 * Edit a message, see it filled in, and send yourself one.
 *
 * THE PREVIEW RENDERS THROUGH THE SAME `fillTemplate` THE SENDER USES, not a
 * lookalike written for the screen. A preview that substitutes differently from
 * the thing that sends is worse than no preview: it builds confidence in
 * wording nobody has actually seen rendered.
 *
 * Sample values are obviously fake — "42", "2026-08-18" — so nothing here can
 * be mistaken for real figures. The point of the preview is the SHAPE of the
 * message, not its content.
 */
export function TemplatesEditor({ templates }: { templates: TemplateRow[] }) {
  const router = useRouter();
  const toast = useToast();
  const [drafts, setDrafts] = useState<Record<string, string>>(
    Object.fromEntries(templates.map((t) => [t.key, t.body]))
  );
  const [busy, setBusy] = useState<string | null>(null);

  const sampleFor = (t: TemplateRow) =>
    Object.fromEntries(
      t.variables.map((v) => [
        v,
        v === "date"
          ? whenDate(new Date().toISOString())
          : v === "cost"
            ? "$4.79"
            : v === "who"
              ? "someone@verzdesign.com"
              : v === "table"
                ? "clients"
                : v === "format"
                  ? "CSV"
                  : v === "attention"
                    ? "• The Freshdesk sync last finished “degraded”"
                    : "42",
      ])
    );

  async function send(key: string, action: "save" | "test", t: TemplateRow) {
    setBusy(`${key}:${action}`);
    try {
      const res = await fetch("/api/admin/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          key,
          body: drafts[key],
          ...(action === "test" ? { sample: sampleFor(t) } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      if (action === "save") {
        toast.success(`“${t.name}” saved.`);
        router.refresh();
      } else {
        toast.success("Sent to you in Lark.");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {templates.map((t) => {
        const draft = drafts[t.key] ?? t.body;
        const { filled, missing } = fillTemplate(draft, sampleFor(t));
        const dirty = draft !== t.body;

        return (
          <Panel
            key={t.key}
            title={t.name}
            description={t.description ?? undefined}
            bodyClassName="p-3"
            actions={
              <>
                <Badge dot={false}>{t.channel}</Badge>
                {!t.enabled && <Badge tone="warning">off</Badge>}
              </>
            }
          >
            <textarea
              value={draft}
              onChange={(e) => setDrafts({ ...drafts, [t.key]: e.target.value })}
              rows={5}
              aria-label={`${t.name} message body`}
              className="w-full rounded-md border border-input bg-card p-2.5 font-mono text-xs leading-relaxed"
            />

            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={!dirty || busy !== null} onClick={() => send(t.key, "save", t)}>
                {busy === `${t.key}:save` ? "Saving…" : "Save"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => send(t.key, "test", t)}
                title="Sends this exact wording to you in Lark, and to nobody else."
              >
                <Send className="size-3.5" />
                {busy === `${t.key}:test` ? "Sending…" : "Send me a test"}
              </Button>
              <span className="text-xs text-muted-foreground">
                Available:{" "}
                {t.variables.map((v) => (
                  <code key={v} className="mr-1">{`{{${v}}}`}</code>
                ))}
              </span>
              {t.updated_by_name && (
                <span className="ml-auto text-[11px] text-muted-foreground">
                  last edited by {t.updated_by_name} on {whenDate(t.updated_at)}
                </span>
              )}
            </div>

            {missing.length > 0 && (
              <Callout tone="warning" className="mt-2">
                <code>{missing.map((m) => `{{${m}}}`).join(", ")}</code> is not one this template
                declares, so it would go out as written. Saving will refuse it.
              </Callout>
            )}

            <div className="mt-3">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                <Eye className="size-3" /> Preview, with sample values
              </div>
              <div className="whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-[13px] leading-relaxed">
                {filled}
              </div>
            </div>
          </Panel>
        );
      })}
    </div>
  );
}
