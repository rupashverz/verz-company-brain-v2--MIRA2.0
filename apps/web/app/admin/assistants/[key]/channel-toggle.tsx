"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Pause or resume a door — roadmap 2.4.3.2.
 *
 * ── THE ENFORCEMENT EXISTED AND THE SWITCH DID NOT ─────────────────────────
 *
 * `channels.status` used to be the console's own favourite defect: a control
 * it displayed and nothing read. §16.0.5 fixed that end — `resolveChannel`
 * now refuses a paused door with `channel_paused`, and the whole ask path
 * honours it. What was left was the mirror image: real enforcement with no way
 * to reach it, so the only way to pause Lark was an UPDATE against the
 * database.
 *
 * ── IT NAMES THE CONSEQUENCE, IT DOES NOT REFUSE ───────────────────────────
 *
 * The models page refuses any change that would leave a complexity tier
 * unreachable, because that state is always a mistake. Pausing every door is
 * NOT always a mistake — "stop answering everywhere, now" is a legitimate and
 * occasionally urgent instruction, and a console that refused it would send
 * somebody to the database at the worst possible moment.
 *
 * So the confirmation says what will happen in the words of the person it
 * happens to ("staff asking in Lark will be told MIRA is unavailable"), and
 * then does it. A confirm that only says "are you sure?" is a speed bump, not
 * information.
 */
export function ChannelToggle({
  assistantKey,
  channelKey,
  channelName,
  kind,
  status,
}: {
  assistantKey: string;
  channelKey: string;
  channelName: string;
  kind: string;
  status: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = status === "active";

  /** What actually stops working, per door, in the asker's terms. */
  const consequence =
    kind === "lark"
      ? "Staff asking in Lark will be told MIRA is unavailable. Existing threads stop getting replies."
      : kind === "web"
        ? "The chat in this console stops answering."
        : kind === "api"
          ? "Service callers get a refusal — that includes the eval suites and any scheduled check."
          : "Questions arriving through this door will be refused.";

  async function toggle() {
    if (
      active &&
      !window.confirm(`Pause "${channelName}"?\n\n${consequence}\n\nIt can be resumed here at any time.`)
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "toggle_channel", assistantKey, channelKey }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? `HTTP ${r.status}`);
        return;
      }
      // Re-render the server component so the badge beside this button and any
      // other view of the same status update together. Setting local state
      // instead would leave the badge saying "active" next to a button
      // offering to resume.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <Button size="sm" variant="ghost" onClick={toggle} disabled={busy} aria-label={active ? "Pause" : "Resume"}>
        {busy ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : active ? (
          <Pause className="size-3.5" />
        ) : (
          <Play className="size-3.5" />
        )}
        {active ? "Pause" : "Resume"}
      </Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}
