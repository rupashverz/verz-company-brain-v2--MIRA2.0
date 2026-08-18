"use client";

import * as React from "react";
import { CheckCircle2, AlertTriangle, Info, X, Undo2 } from "lucide-react";
import { cn } from "@/lib/ui";

/**
 * Console feedback. Roadmap §2.11.4.2, and the console half of the decision in
 * §2.12.5: this system owns its own messages.
 *
 * WHAT WAS WRONG. Every action in this console reported failure as one red line
 * somewhere on the page and success as **nothing at all**. You changed
 * somebody's role, the page refreshed, and whether it had worked was something
 * you inferred from the row looking different. That is the state a console is
 * in before it has a feedback layer, and it is why "did that save?" gets asked.
 *
 * THREE RULES, and they are about the words rather than the widget:
 *
 *   1. **Say what changed, and to what.** "Poonam moved to Maintenance" beats
 *      "Saved". A generic success message is only marginally better than
 *      silence, because it confirms that SOMETHING happened rather than the
 *      thing you meant.
 *   2. **An error names the thing that failed and what to do.** The server
 *      already returns good sentences; the job here is not to swallow them
 *      behind "Something went wrong".
 *   3. **Reversible actions offer the reverse**, not a confirmation beforehand.
 *      A dialog asks everyone to think about the rare mistake; undo costs the
 *      person who made it one click and everybody else nothing.
 *
 * Deliberately dependency-free: a stack of divs and a timer. A toast library
 * would be a third of the size of this comment in bundle terms and a new thing
 * to keep current.
 */

export type ToastTone = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

interface ToastItem {
  id: number;
  tone: ToastTone;
  message: React.ReactNode;
  action?: ToastAction;
}

interface ToastApi {
  success: (message: React.ReactNode, action?: ToastAction) => void;
  error: (message: React.ReactNode) => void;
  info: (message: React.ReactNode, action?: ToastAction) => void;
}

const ToastContext = React.createContext<ToastApi | null>(null);

/**
 * Errors stay until dismissed; everything else clears itself.
 *
 * An error that vanishes after four seconds is one somebody misses while
 * looking at the thing that failed, and then reports as "it just did nothing".
 */
const AUTO_DISMISS_MS = 5000;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(1);

  const remove = React.useCallback((id: number) => {
    setItems((current) => current.filter((t) => t.id !== id));
  }, []);

  const push = React.useCallback(
    (tone: ToastTone, message: React.ReactNode, action?: ToastAction) => {
      const id = nextId.current++;
      setItems((current) => [...current, { id, tone, message, action }]);
      if (tone !== "error") {
        setTimeout(() => remove(id), AUTO_DISMISS_MS);
      }
    },
    [remove]
  );

  const api = React.useMemo<ToastApi>(
    () => ({
      success: (message, action) => push("success", message, action),
      error: (message) => push("error", message),
      info: (message, action) => push("info", message, action),
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {/*
        `aria-live="polite"` rather than "assertive": these announce after the
        current sentence instead of interrupting it, which is right for
        confirmation. The region exists even when empty, because a live region
        added to the DOM at the same moment as its content is frequently not
        announced at all.
      */}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(26rem,calc(100vw-2rem))] flex-col gap-2"
      >
        {items.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px] shadow-lg animate-fade-in",
              t.tone === "success" && "border-success/30 bg-success-muted text-success",
              t.tone === "error" && "border-danger/30 bg-danger-muted text-danger",
              t.tone === "info" && "border-border bg-card text-foreground"
            )}
          >
            <span className="mt-0.5 shrink-0">
              {t.tone === "success" ? (
                <CheckCircle2 className="size-4" />
              ) : t.tone === "error" ? (
                <AlertTriangle className="size-4" />
              ) : (
                <Info className="size-4" />
              )}
            </span>
            <div className="min-w-0 flex-1 leading-relaxed">{t.message}</div>
            {t.action && (
              <button
                type="button"
                onClick={async () => {
                  remove(t.id);
                  await t.action!.onClick();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium underline-offset-2 hover:underline"
              >
                <Undo2 className="size-3.5" />
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              onClick={() => remove(t.id)}
              aria-label="Dismiss"
              className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/**
 * Throws outside a provider rather than returning a no-op.
 *
 * A silent no-op means a screen that reports nothing looks exactly like a
 * screen whose provider was never mounted, and the second one is a bug you find
 * months later when somebody says the console never confirms anything.
 */
export function useToast(): ToastApi {
  const ctx = React.useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used inside <ToastProvider> (mounted in AppShell)");
  }
  return ctx;
}
