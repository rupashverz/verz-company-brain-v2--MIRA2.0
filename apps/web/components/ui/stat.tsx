import * as React from "react";
import { cn } from "@/lib/ui";

/**
 * A single figure, with room for the sentence that stops it being misread.
 *
 * This is the component the Overview is built from, and the constraint it
 * encodes is Rupash's: *"In backend should have make sense information that any
 * ADMIN would like to see."* Every tile therefore has three slots and the third
 * is not optional decoration:
 *
 *   value   the number
 *   label   what it counts
 *   note    what it does NOT mean
 *
 * "126 people" needs no note. "37 answers rated" absolutely does, because the
 * unrated 252 are not approval, and a tile that shows the figure without that
 * sentence is how a quality dashboard starts lying. The old console had the
 * sentences and no structure to hang them on, so they were inline strings in a
 * div that happened to be styled `fontSize: 12`.
 */
export function Stat({
  value,
  label,
  note,
  tone = "neutral",
  secondary,
  className,
}: {
  value: React.ReactNode;
  label: React.ReactNode;
  note?: React.ReactNode;
  /** Raises the figure's colour only when the number itself is the problem. */
  tone?: "neutral" | "success" | "warning" | "danger";
  /** Shown small beside the value, e.g. "/ 126". */
  secondary?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-lg border bg-card p-4",
        tone === "danger" && "border-danger/30",
        tone === "warning" && "border-warning/40",
        tone === "neutral" && "border-border",
        tone === "success" && "border-border",
        className
      )}
    >
      <div className="flex items-baseline gap-1.5">
        <span
          className={cn(
            "font-display text-3xl font-semibold leading-none tabular",
            tone === "danger" && "text-danger",
            tone === "warning" && "text-warning-foreground",
            tone === "success" && "text-success"
          )}
        >
          {value}
        </span>
        {secondary && (
          <span className="text-sm font-normal text-muted-foreground">{secondary}</span>
        )}
      </div>
      <div className="mt-2 text-xs font-medium text-foreground">{label}</div>
      {note && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
  );
}

/** A row of tiles that wraps rather than scrolling sideways on a phone. */
export function StatRow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
        className
      )}
    >
      {children}
    </div>
  );
}
