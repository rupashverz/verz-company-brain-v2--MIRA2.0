"use client";

import { useState } from "react";
import { Users, Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

/**
 * 2.4.4.3 — who can actually see the answers in this group.
 *
 * ── THE ITEM IS AN ACCESS QUESTION WEARING A ROSTER'S CLOTHES ─────────────
 *
 * Its own words: *"who can see these answers is the question approval is
 * really asking."* Approving a group is not approving the people who ASK in it
 * — the whitelist does that, per person, on every message. It is approving
 * everyone who will READ the reply, and until now nothing could name them.
 *
 * The gap is structural rather than a bug: `/api/brain/ask` checks the asker,
 * and the answer then lands in a chat where every member sees it. **A person
 * the access layer would refuse can read every answer MIRA gives in a group
 * they are in.** Making the answering path check the audience instead would
 * mean MIRA refusing to answer in any group holding one unrecognised person,
 * which silences her everywhere. So this is information for the person
 * approving, not a new gate.
 *
 * ── IT LEADS WITH THE READERS WHO CANNOT ASK ─────────────────────────────
 *
 * A list of eight colleagues is a roster and tells nobody anything. The row
 * that matters is the suspended contractor or the person with no directory
 * entry, so the summary states those first and the full list is secondary.
 * Four states, not two: **suspended** is in the directory and deliberately
 * outside the whitelist, **inactive** is marked not-here, **unknown** has no
 * row at all. Collapsing them into "not staff" would hide the one that is a
 * decision rather than an oddity.
 */
type Member = { openId: string; name: string | null; status: "staff" | "suspended" | "inactive" | "unknown" };
type Result = {
  members: Member[];
  total: number | null;
  truncated: boolean;
  counts: Record<string, number>;
};

const TONE: Record<Member["status"], "success" | "warning" | "danger" | "neutral"> = {
  staff: "neutral",
  suspended: "danger",
  inactive: "warning",
  unknown: "warning",
};

export function ChatMembers({ chatId, chatName }: { chatId: string; chatName: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/chat-members?chatId=${encodeURIComponent(chatId)}`);
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? `HTTP ${r.status}`);
        return;
      }
      setResult(j as Result);
      setOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Everyone who can READ and could not ASK. The number this control exists
  // for — the roster is context for it, not the other way round.
  const cannotAsk = result
    ? (result.counts.suspended ?? 0) + (result.counts.inactive ?? 0) + (result.counts.unknown ?? 0)
    : 0;

  return (
    <div className="mt-2">
      {!result && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={load} title={`Read the member list of ${chatName} from Lark`}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Users className="size-3.5" />}
          {busy ? "Reading…" : "Who can see the answers?"}
        </Button>
      )}

      {error && <p className="text-[11px] text-destructive">{error}</p>}

      {result && (
        <div className="text-[11px]">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 hover:bg-muted/60"
            onClick={() => setOpen((v) => !v)}
          >
            <Users className="size-3.5 text-muted-foreground" />
            <span className="font-medium">
              {result.total ?? result.members.length} in this chat
            </span>
            {cannotAsk > 0 ? (
              <span className="inline-flex items-center gap-1 text-warning-foreground">
                <AlertTriangle className="size-3" />
                {cannotAsk} can read and could not ask
              </span>
            ) : (
              <span className="text-muted-foreground">everyone here is on the staff list</span>
            )}
          </button>

          {result.truncated && (
            <p className="mt-1 text-muted-foreground">
              Only the first few hundred members were read, so this list is incomplete — the count
              above is Lark&rsquo;s own and is right.
            </p>
          )}

          {open && (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {/* Sorted so the answerable question is at the front: anyone who
                  cannot ask comes first, because a warning at the end of
                  forty names is a warning nobody reads. */}
              {[...result.members]
                .sort((a, b) => (a.status === "staff" ? 1 : 0) - (b.status === "staff" ? 1 : 0))
                .map((m) => (
                  <li key={m.openId}>
                    <Badge tone={TONE[m.status]} dot={m.status !== "staff"}>
                      {m.name ?? m.openId.slice(0, 12)}
                      {m.status !== "staff" ? ` · ${m.status}` : ""}
                    </Badge>
                  </li>
                ))}
            </ul>
          )}

          {cannotAsk > 0 && open && (
            <p className="mt-2 max-w-[520px] leading-relaxed text-muted-foreground">
              MIRA checks who ASKS, on every message. She cannot check who reads — the answer goes
              into the chat and everyone in it sees it. That is not a gap to close in the answering
              path (refusing in any group with one unrecognised member would silence her almost
              everywhere); it is the thing approving this group actually decides.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
