import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/ui";

/**
 * Status, as a shape and a word — never as a colour alone.
 *
 * The old console signalled every state with coloured text: red for a failed
 * sync, amber for a warning, green for healthy. Roughly one man in twelve
 * cannot separate the first two, and nobody can separate them in a screenshot
 * printed in grey. Each variant here carries its own dot AND its own label, so
 * the colour is reinforcement rather than the whole message (§2.10.5.7).
 */
const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
  {
    variants: {
      tone: {
        neutral: "border-border bg-muted text-muted-foreground",
        success: "border-success/25 bg-success-muted text-success",
        warning: "border-warning/40 bg-warning-muted text-warning-foreground",
        danger: "border-danger/25 bg-danger-muted text-danger",
        brand: "border-brand/25 bg-brand-muted text-brand",
      },
    },
    defaultVariants: { tone: "neutral" },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  /** Set false for a plain pill with no status dot, e.g. a count. */
  dot?: boolean;
}

export function Badge({ className, tone, dot = true, children, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      {dot && (
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            tone === "success" && "bg-success",
            tone === "warning" && "bg-warning",
            tone === "danger" && "bg-danger",
            tone === "brand" && "bg-brand",
            (!tone || tone === "neutral") && "bg-muted-foreground"
          )}
        />
      )}
      {children}
    </span>
  );
}
