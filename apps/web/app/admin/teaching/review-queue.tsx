"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
// TYPE-ONLY, AND THE VALUES ARRIVE AS A PROP — found by `npm run build`,
// which is why CLAUDE.md says to run it rather than `tsc --noEmit`. A value
// import of `DESTINATIONS` pulls `lib/brain/teaching.ts` into the CLIENT
// bundle, and that module reaches `pii-scan.ts` -> `node:crypto`, which
// webpack cannot resolve for the browser. `import type` is erased entirely,
// so the union still guards this file with no runtime edge at all. The list
// itself is still the one in teaching.ts; the server page passes it down,
// rather than a second copy being spelled out here.
import type { Destination } from "@/lib/brain/teaching";

/**
 * APPROVE OR DECLINE ONE PROPOSED CORRECTION — 16.F.53.
 *
 * The destination is a SELECT rather than a fixed value, because the one the
 * proposal carries was never a decision. `proposeCorrection` files everything
 * from chat as `memory` — the header there says so outright, "the PROPOSED
 * destination, not a decision" — since a per-client fact is what a reviewer
 * confirms most often. The reviewer is the first person in the chain who can
 * actually tell a client fact from a department procedure.
 *
 * ── WHY THE BUTTONS POST RATHER THAN WRITING ────────────────────────────────
 *
 * Every write in this console goes through `app/api/admin/*`, and
 * `evals/admin-authorization.mjs` walks that directory asserting each route
 * calls `requireAdminApi`. A server action writing directly from this file
 * would be a write path that omission-detector cannot see — the same reason
 * /admin/synthesis is honestly read-only rather than growing a button whose
 * guard nothing checks.
 *
 * ── AND WHY DECLINE ASKS FOR A REASON ───────────────────────────────────────
 *
 * The route requires one. A cleared queue with no reasons cannot be told
 * apart from a queue somebody found annoying, which is precisely what the
 * triage note on /admin/platform/quality exists to prevent.
 */
export function ReviewActions({
  id,
  proposedDestination,
  destinations,
  memoryWillResolve,
}: {
  id: string;
  proposedDestination: string;
  /** `DESTINATIONS` from teaching.ts, passed down — see the import note above. */
  destinations: readonly Destination[];
  /** False when destination `memory` would be declined for having no entity. */
  memoryWillResolve: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState(false);
  const [destination, setDestination] = useState<Destination>(
    (destinations as readonly string[]).includes(proposedDestination)
      ? (proposedDestination as Destination)
      : "memory"
  );

  async function post(body: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/teaching", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      // The destination handler can refuse even on a 200 — `writeMemory`
      // returns `rejected` when no entity resolves. Reporting "applied" for
      // that would be this console telling somebody a fact is live when it is
      // not, which is the failure the whole gate exists to avoid.
      const outcome = json.destinationResult?.status;
      if (outcome && outcome !== "written") {
        const detail =
          (json.destinationResult?.resultDetail?.reason as string | undefined) ??
          "the destination did not accept it";
        toast.error(`Not applied — ${detail}`);
      } else {
        toast.success(okMessage);
      }
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const memoryBlocked = destination === "memory" && !memoryWillResolve;

  return (
    <div className="flex flex-col items-end gap-2">
      <label className="sr-only" htmlFor={`dest-${id}`}>
        Destination for this correction
      </label>
      <select
        id={`dest-${id}`}
        className="h-8 rounded-md border bg-background px-2 text-xs"
        value={destination}
        disabled={busy}
        onChange={(e) => setDestination(e.target.value as Destination)}
      >
        {destinations.map((d) => (
          <option key={d} value={d}>
            {d.replace(/_/g, " ")}
          </option>
        ))}
      </select>

      {memoryBlocked && (
        <span className="max-w-[220px] text-right text-[11px] leading-relaxed text-warning-foreground">
          No client is anchored to this answer, so memory has nothing to attach to. Pick another destination.
        </span>
      )}

      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || memoryBlocked}
          onClick={async () => {
            const result = await confirmAction({
              title: "Apply this correction",
              body:
                destination === "memory"
                  ? "It becomes a stored fact that is injected into future answers. A wrong one argues with the records every time MIRA answers about this client."
                  : `It is written to ${destination.replace(/_/g, " ")}.`,
              confirmLabel: "Apply",
            });
            if (!result) return;
            await post({ applyCorrectionId: id, destination }, "Applied. MIRA will use it from the next question.");
          }}
        >
          <Check className="size-3.5" /> Approve
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          className="text-muted-foreground"
          onClick={async () => {
            const result = await confirmAction({
              title: "Decline this correction",
              body: "Nothing is written and the proposal leaves the queue. The reason is what somebody reads if the same complaint comes back.",
              confirmLabel: "Decline",
              prompt: {
                label: "Why?",
                placeholder: "already correct · too vague · the data was fixed instead",
                required: true,
              },
            });
            if (!result) return;
            await post({ rejectCorrectionId: id, rejectReason: result.value }, "Declined.");
          }}
        >
          <X className="size-3.5" /> Decline
        </Button>
      </div>
    </div>
  );
}
