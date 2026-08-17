import * as React from "react";
import { cn } from "@/lib/ui";

/**
 * A page's heading, and a section's heading. One place, so that eleven screens
 * cannot each decide what 24px means.
 */
/**
 * The page's title bar.
 *
 * A RULE UNDER IT, and the description clamped to two lines. Before this, a
 * page opened with a heading and up to four lines of grey prose, so the first
 * actual content began 130px down and every screen looked like an essay. The
 * border is what separates "which page am I on" from "what is on it" — the same
 * job the panel edges do further down.
 */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3 border-b pb-4">
      <div className="min-w-0">
        <h1 className="font-display text-xl font-semibold tracking-tight">{title}</h1>
        {description && (
          <p className="mt-1 line-clamp-2 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-3 mt-10 flex flex-wrap items-end justify-between gap-2", className)}>
      <div className="min-w-0">
        <h2 className="font-display text-base font-semibold">{title}</h2>
        {description && (
          <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/**
 * What to show when there is nothing to show.
 *
 * An empty state is a real state and it is usually the most informative one:
 * "nothing needs attention" is the answer an administrator most wants and the
 * one a bare blank space fails to give.
 */
export function EmptyState({
  icon,
  title,
  description,
  tone = "neutral",
  className,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  tone?: "neutral" | "success";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border border-dashed p-4",
        tone === "success" ? "border-success/30 bg-success-muted/40" : "border-border bg-muted/40",
        className
      )}
    >
      {icon && (
        <span className={cn("mt-0.5", tone === "success" ? "text-success" : "text-muted-foreground")}>
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <p className={cn("text-sm font-medium", tone === "success" && "text-success")}>{title}</p>
        {description && (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
    </div>
  );
}
