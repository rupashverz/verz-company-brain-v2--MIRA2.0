import * as React from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/ui";

/**
 * A panel: the container almost everything on a page should sit in.
 *
 * WHY THIS EXISTS. The console was converted to the design system screen by
 * screen and still looked like the old one, and measuring it said exactly why:
 * on a typical page only 2 of 7 top-level blocks had any container at all. A
 * heading, then a bare grid, then another heading, then a bare table, all
 * floating directly on the page background. That is the shape of a DOCUMENT.
 * A console reads as a product when its content sits in surfaces with edges,
 * and the edges are what tell you where one thing stops and the next begins.
 *
 * THE DESCRIPTION GOES BEHIND AN ICON, NOT INTO THE BODY. This repo's screens
 * carry unusually good explanations — "unrated is not approval", "a refusal and
 * an outage are the same symptom from a chat" — and they are worth keeping.
 * They are not worth three lines of grey prose above every table, which is what
 * pushed the actual content below the fold. So `description` becomes a tooltip
 * on an info icon in the panel header: one hover away, nought pixels tall.
 * Anything that must be read before acting stays in the body as a callout.
 */
export function Panel({
  title,
  description,
  count,
  actions,
  toolbar,
  children,
  className,
  bodyClassName,
}: {
  title?: React.ReactNode;
  /** Shown on hover behind an info icon. Keep the sentence; lose the paragraph. */
  description?: string;
  /** Rendered beside the title, e.g. "126". */
  count?: React.ReactNode;
  /** Right side of the header: buttons. */
  actions?: React.ReactNode;
  /** A second header row for search and filters, so they belong to the table. */
  toolbar?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("overflow-hidden rounded-lg border bg-card", className)}>
      {(title || actions || toolbar) && (
        <header className="border-b">
          {(title || actions) && (
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              {title && (
                <h2 className="font-display text-sm font-semibold">
                  {title}
                  {count != null && (
                    <span className="ml-1.5 font-sans text-xs font-normal text-muted-foreground tabular">
                      {count}
                    </span>
                  )}
                </h2>
              )}
              {description && (
                <span
                  title={description}
                  className="inline-flex cursor-help text-muted-foreground/60 hover:text-muted-foreground"
                >
                  <Info className="size-3.5" />
                  <span className="sr-only">{description}</span>
                </span>
              )}
              {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
            </div>
          )}
          {toolbar && <div className="border-t bg-muted/30 px-3 py-2">{toolbar}</div>}
        </header>
      )}
      <div className={cn(bodyClassName)}>{children}</div>
    </section>
  );
}

/**
 * A short, loud note inside a panel — the thing that MUST be read, as opposed to
 * the background that merely helps. Kept rare on purpose: if every panel has
 * one, none of them are read.
 */
export function Callout({
  tone = "warning",
  icon,
  children,
  className,
}: {
  tone?: "warning" | "danger" | "success" | "neutral";
  icon?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] leading-relaxed",
        tone === "warning" && "border-warning/40 bg-warning-muted",
        tone === "danger" && "border-danger/30 bg-danger-muted text-danger",
        tone === "success" && "border-success/30 bg-success-muted text-success",
        tone === "neutral" && "border-border bg-muted/50",
        className
      )}
      role={tone === "danger" ? "alert" : undefined}
    >
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
