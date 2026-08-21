"use client";

import { createBrowserClient } from "@supabase/ssr";
import { LogOut } from "lucide-react";
import { cn } from "@/lib/ui";

/**
 * Sign out. A client component because the page around it is server rendered —
 * the session lives in a cookie the browser must clear.
 *
 * TWO SHAPES, ONE BEHAVIOUR. The chat page wants a quiet inline control beside
 * an email address; the admin sidebar wants something a person can actually
 * find. Rupash, 2026-08-21: *"I don't see any logout button anywhere"* — and he
 * was right, the console never rendered this at all. Splitting the behaviour
 * into two components would have been the other way to get there, and is how a
 * second sign-out ends up not clearing the same things as the first.
 *
 * Styled from tokens. This file used to set `color: "#888"` inline, which the
 * console's own rule forbids and which is invisible in light mode and wrong in
 * dark — the same defect the login page had, for the same reason: both predate
 * the design system and neither sits under `app/admin`, where the rule is
 * enforced by grep.
 */
export function SignOut({
  variant = "inline",
  className,
}: {
  variant?: "inline" | "block";
  className?: string;
}) {
  async function signOut() {
    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
    await supabase.auth.signOut();
    // A full navigation rather than a router push: the middleware has to see
    // the cleared cookie, and a client-side transition would keep the old
    // server components mounted with a session that no longer exists.
    window.location.href = "/login";
  }

  return (
    <button
      type="button"
      onClick={signOut}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        variant === "block"
          ? "w-full justify-start px-2 py-1.5 hover:bg-muted"
          : "underline-offset-4 hover:underline",
        className
      )}
    >
      <LogOut className="size-3.5 shrink-0" aria-hidden />
      Sign out
    </button>
  );
}
