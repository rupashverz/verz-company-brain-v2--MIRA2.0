import { VerzLogo } from "@/components/brand/verz-logo";

/**
 * The frame every signed-out screen sits in: sign-in and the two-factor check.
 *
 * ONE SHELL, TWO SCREENS, DELIBERATELY. They were built at different times and
 * looked it — the login page was raw inline styles with `#555` and `crimson`
 * hardcoded, which the console's own rule forbids ("do not write an inline
 * style ... one stray `#666` is invisible in light mode and wrong in dark"),
 * and it was invisible to that rule because the rule greps `app/admin` and this
 * page is not under it. The two-factor page had already been converted. So the
 * first thing somebody saw looked nothing like the second.
 *
 * Everything here is a token. The rule the admin console lives by applies to
 * the signed-out screens too, and now there is one place that decides it.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-12">
      <div className="w-full max-w-[400px]">
        {/* The logo sits ABOVE the card, not inside it. On a sign-in screen the
            brand is the reassurance that you are on the right site, and it
            reads faster against the page than inside a bordered box. */}
        <div className="mb-6 flex justify-center">
          <VerzLogo width={148} priority />
        </div>

        <div className="rounded-xl border bg-card p-7 shadow-sm">
          <h1 className="font-display text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && (
            <div className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{subtitle}</div>
          )}
          <div className="mt-6">{children}</div>
        </div>

        {footer && (
          <div className="mt-5 text-center text-xs leading-relaxed text-muted-foreground">
            {footer}
          </div>
        )}
      </div>
    </main>
  );
}

/**
 * A message inside the card — a reason, a warning, an error.
 *
 * `tone` rather than a colour, so a caller cannot reach for `crimson` again.
 * The login page had exactly that: two `color: "crimson"` strings, one for a
 * wrong email domain and one for an unexpected Supabase failure, which are not
 * the same severity and were rendered identically.
 */
export function AuthNote({
  tone = "muted",
  children,
}: {
  tone?: "muted" | "warning" | "danger" | "success";
  children: React.ReactNode;
}) {
  const tones = {
    muted: "border-border bg-muted/50 text-muted-foreground",
    warning: "border-brand/30 bg-brand/10 text-foreground",
    danger: "border-danger/30 bg-danger/10 text-foreground",
    success: "border-border bg-muted/50 text-foreground",
  } as const;

  return (
    <div className={`rounded-lg border px-3.5 py-3 text-sm leading-relaxed ${tones[tone]}`}>
      {children}
    </div>
  );
}
