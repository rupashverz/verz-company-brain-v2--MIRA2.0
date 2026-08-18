"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

/**
 * "I have looked at this and it needs nothing."
 *
 * Deliberately NOT called "resolve" or "dismiss". Resolving implies the site
 * was fixed, and dismissing implies the finding was wrong; the common case is
 * neither — a hosting block that drops our probes, or a domain the client
 * moved away from on purpose. Acknowledging records that a person made that
 * judgement, and who.
 *
 * It offers Undo rather than confirming first, because it is entirely
 * reversible and the cost of a mistaken click is one more click.
 */
export function Acknowledge({ domain, finding }: { domain: string; finding: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function send(acknowledge: boolean) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/site-checks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, acknowledge }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
      if (acknowledge) {
        toast.success(`${domain} acknowledged. It will stop appearing here.`, {
          label: "Undo",
          onClick: () => send(false),
        });
      } else {
        toast.success(`${domain} is back on the list.`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => send(true)}
      title={`Record that somebody has looked at "${finding}" on ${domain} and it needs nothing. The nightly sweep keeps checking it.`}
    >
      <Check className="size-3.5" />
      {busy ? "…" : "Acknowledge"}
    </Button>
  );
}

/** Shown on the acknowledged list, to put one back. */
export function Unacknowledge({ domain }: { domain: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await fetch("/api/admin/site-checks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ domain, acknowledge: false }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
          router.refresh();
          toast.success(`${domain} is back on the list.`);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Undo2 className="size-3.5" /> Put back
    </Button>
  );
}
