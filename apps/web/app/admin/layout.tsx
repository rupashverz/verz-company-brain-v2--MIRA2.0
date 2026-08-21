import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { getAdminSession } from "@/lib/admin/guard";
import { AppShell } from "@/components/admin/app-shell";

/**
 * The admin console shell.
 *
 * Nav structure and its reasoning now live in `components/admin/app-shell.tsx`;
 * this file decides only who gets to see it.
 *
 * STILL GUARDED HERE, and no longer ONLY here. Every page under /admin also
 * calls `requireAdmin()` for itself (§2.10.1.3), because Next does not
 * re-render a shared layout on client-side navigation, so a check that lives
 * only at this level runs once per hard load and then stops. This one survives
 * because it is what produces the explanation below: a page-level guard answers
 * with a 404, which is right for a deep link and unhelpful for somebody who
 * followed a link from the app.
 *
 * Deliberately not in middleware.ts: that runs on the Edge and would need its
 * own database round trip per request to resolve capabilities, which would make
 * `employee_capabilities()` no longer the single definition of who may do what.
 */
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { email, isAdmin } = await getAdminSession();

  if (!isAdmin) {
    return (
      <main className="mx-auto max-w-xl px-4 py-24">
        <div className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning-muted p-4">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warning-foreground" />
          <div>
            <h1 className="font-display text-base font-semibold">Admin console</h1>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              {email
                ? `${email} doesn't have the Administration capability, so this console isn't available.`
                : "You need to sign in to reach the admin console."}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              If that looks wrong, whoever holds Administration can grant it under People.
            </p>
            {/* This one STAYS. The sidebar link was removed as redundant,
                but this page is a dead end -- no nav, no console -- so it needs
                exactly one way out. Renamed from "MIRA-Web", an internal
                codename, on the one screen where the reader is already unsure
                what went wrong. */}
            <Link href="/" className="mt-3 inline-block text-sm text-brand hover:underline">
              ← Go to the assistant
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return <AppShell email={email}>{children}</AppShell>;
}
