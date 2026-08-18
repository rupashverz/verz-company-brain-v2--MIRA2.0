"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/table";

/**
 * Confirmation for the things Undo cannot cover. Roadmap §2.11.4.1 and 2.11.4.3.
 *
 * WHY NOT JUST MORE UNDO. Undo is the better pattern and it is used wherever it
 * fits: a role change, an activation, a price. It stops fitting when the thing
 * being destroyed cannot be reconstructed from what is on screen — a deleted
 * knowledge document is gone with its text, and a deleted role takes every
 * capability of everyone still on it. Those need the decision made BEFORE.
 *
 * THE DIALOG STATES THE BLAST RADIUS, which is the part `window.confirm` cannot
 * do. Roles already computed "41 people are on this" and could only tell you
 * AFTER you clicked, as an error. Now it is on the dialog, before.
 *
 * TYPED CONFIRMATION IS FOR THE IRREVERSIBLE ONES ONLY. Asking somebody to type
 * a name is a real cost, and spending it on everything is how people learn to
 * copy-paste without reading. Set `typeToConfirm` when the row cannot come back.
 *
 * Radix supplies the parts that are tedious and easy to get wrong: focus trap,
 * restore on close, Escape, `aria-modal`, and the labelling that makes a
 * screen reader announce this as a dialog rather than as text that appeared.
 */

export interface ConfirmOptions {
  title: string;
  /** What will happen. Rendered as a list when several. */
  consequences?: React.ReactNode[];
  body?: React.ReactNode;
  confirmLabel?: string;
  /** Exact text the person must type. Reserve for the truly irreversible. */
  typeToConfirm?: string;
  destructive?: boolean;
  /** Ask for a note or reason at the same time. */
  prompt?: { label: string; placeholder?: string; required?: boolean };
}

/** `null` means cancelled. `value` is "" when no prompt was configured. */
export type ConfirmResult = { value: string } | null;

type Pending = ConfirmOptions & { resolve: (r: ConfirmResult) => void };

const ConfirmContext = React.createContext<((o: ConfirmOptions) => Promise<ConfirmResult>) | null>(
  null
);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [typed, setTyped] = React.useState("");
  const [note, setNote] = React.useState("");

  const confirm = React.useCallback(
    (options: ConfirmOptions) =>
      new Promise<ConfirmResult>((resolve) => {
        setTyped("");
        setNote("");
        setPending({ ...options, resolve });
      }),
    []
  );

  const close = (result: ConfirmResult) => {
    pending?.resolve(result);
    setPending(null);
  };

  const typeOk = !pending?.typeToConfirm || typed.trim() === pending.typeToConfirm;
  const noteOk = !pending?.prompt?.required || note.trim() !== "";
  const canConfirm = typeOk && noteOk;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <DialogPrimitive.Root
        open={pending !== null}
        // Escape and the overlay both cancel, and cancelling must resolve the
        // promise rather than leaving the caller waiting forever.
        onOpenChange={(open) => {
          if (!open) close(null);
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-foreground/30 backdrop-blur-[1px]" />
          <DialogPrimitive.Content
            className="fixed left-1/2 top-1/2 z-[71] w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-card p-4 shadow-xl animate-fade-in"
          >
            <div className="flex items-start gap-3">
              {pending?.destructive && (
                <span className="mt-0.5 shrink-0 text-danger">
                  <AlertTriangle className="size-5" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="font-display text-sm font-semibold">
                  {pending?.title}
                </DialogPrimitive.Title>

                {pending?.body && (
                  <DialogPrimitive.Description asChild>
                    <div className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                      {pending.body}
                    </div>
                  </DialogPrimitive.Description>
                )}

                {pending?.consequences && pending.consequences.length > 0 && (
                  <ul className="mt-2 flex flex-col gap-1 text-[13px] leading-relaxed">
                    {pending.consequences.map((c, i) => (
                      <li key={i} className="flex gap-2">
                        <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-danger" />
                        <span>{c}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {pending?.prompt && (
                  <label className="mt-3 block text-xs text-muted-foreground">
                    {pending.prompt.label}
                    <Input
                      autoFocus
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder={pending.prompt.placeholder}
                      className="mt-1 w-full"
                    />
                  </label>
                )}

                {pending?.typeToConfirm && (
                  <label className="mt-3 block text-xs text-muted-foreground">
                    Type <code className="text-foreground">{pending.typeToConfirm}</code> to confirm
                    <Input
                      autoFocus={!pending.prompt}
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      aria-label={`Type ${pending.typeToConfirm} to confirm`}
                      className="mt-1 w-full"
                    />
                  </label>
                )}

                <div className="mt-4 flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => close(null)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant={pending?.destructive ? "destructive" : "default"}
                    disabled={!canConfirm}
                    onClick={() => close({ value: note.trim() })}
                    className={cn(!canConfirm && "cursor-not-allowed")}
                  >
                    {pending?.confirmLabel ?? "Confirm"}
                  </Button>
                </div>
              </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </ConfirmContext.Provider>
  );
}

/**
 * Returns a function with the same shape as `window.confirm`, except that it
 * resolves to the note as well and can refuse to enable its own button.
 */
export function useConfirm() {
  const ctx = React.useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm must be used inside <ConfirmProvider> (mounted in AppShell)");
  return ctx;
}
