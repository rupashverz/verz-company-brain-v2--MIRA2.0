"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";

/**
 * Mark a bad answer dealt with, and say what was done.
 *
 * The note is asked for in the dialog rather than being optional, because
 * "handled" on its own cannot be told apart from dismissing a list that had
 * grown annoying. Most of these end in one of three states — the prompt was
 * changed, the data was wrong and has been corrected, or MIRA was right and the
 * asker was mistaken — and only the note carries which.
 */
export function Triage({
  id,
  triagedAt,
  triageNote,
  triagedByName,
}: {
  id: string;
  triagedAt: string | null;
  triageNote: string | null;
  triagedByName: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState(false);

  async function send(note: string | null, undo = false) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, note, undo }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
      toast.success(undo ? "Back on the list." : "Marked handled.", undo ? undefined : {
        label: "Undo",
        onClick: () => send(null, true),
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (triagedAt) {
    return (
      <div className="flex flex-col items-end gap-1">
        <Badge tone="success" dot={false}>
          <Check className="size-3" /> handled
        </Badge>
        {triageNote && (
          <span className="max-w-[240px] text-right text-[11px] leading-relaxed text-muted-foreground">
            &ldquo;{triageNote}&rdquo;
            {triagedByName ? ` — ${triagedByName}` : ""}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => send(null, true)}
          className="text-muted-foreground"
        >
          <Undo2 className="size-3" /> Put back
        </Button>
      </div>
    );
  }

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        const result = await confirmAction({
          title: "Mark this handled",
          body: "It drops off this list. The note is what somebody reads in three months when the same complaint comes back.",
          confirmLabel: "Mark handled",
          prompt: {
            label: "What was done?",
            placeholder: "prompt changed · data corrected · MIRA was right",
            required: true,
          },
        });
        if (!result) return;
        await send(result.value);
      }}
    >
      <Check className="size-3.5" /> Handled
    </Button>
  );
}
