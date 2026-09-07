import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/section";
import { FormPickerHarness } from "./harness";

/**
 * A visual QC harness for the "which form on this page" picker — DEV ONLY.
 *
 * ── WHY THIS EXISTS, AND WHY IT IS NOT A TEST ─────────────────────────────
 *
 * Same reason `/design/tables` exists. The picker lives inside a dialog on
 * `/admin/platform/site-health`, which is behind Supabase magic-link auth, and
 * a server-minted link cannot sign a browser in: `exchangeCodeForSession` is
 * PKCE and needs a `code_verifier` the browser stored during its own
 * `signInWithOtp`. So nobody but Rupash at his own laptop can look at it, and
 * "it should be fine" is how the sidebar spent weeks eating half a 390px
 * screen.
 *
 * The fixtures are the REAL shapes, taken from the live scan on 2026-09-07:
 * two Contact Form 7 forms on seo.verzdesign.com's homepage that differ only
 * by heading and one field name, three on its contact page, and a page whose
 * only form is a search box. Those are the cases where the wrong choice is
 * easy, which is the whole point of showing the button words and the heading
 * rather than an id.
 *
 * ── IT IS OFF IN PRODUCTION, IN CODE, NOT BY CONVENTION ───────────────────
 *
 * `middleware.ts` matches `/`, `/admin/*`, `/api/brain/*` and `/api/admin/*`
 * and nothing else, so a route outside those is public. Fine for a page with
 * no real data; the guard is the first statement here rather than a note
 * asking the next person to remember.
 */
export const dynamic = "force-dynamic";

export default function SiteFormsHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <PageHeader
        title="Which form on this page"
        description="Dev-only harness. Fixtures from the live scan on 2026-09-07; no network, no auth."
      />
      <FormPickerHarness />
    </div>
  );
}
