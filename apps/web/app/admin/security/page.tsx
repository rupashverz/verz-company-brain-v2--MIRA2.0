import { requireAdminAllowingEnrolment } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { MfaSetup } from "./mfa-setup";

export const dynamic = "force-dynamic";

/**
 * Security — the settings that are about the person signing in rather than
 * about the system. Roadmap §2.12.1.
 *
 * Separate from Settings on purpose. Everything there is a policy that applies
 * to everybody and is stored in one table; everything here belongs to the
 * account you are signed in as and is stored by Supabase against that user.
 * Mixing them would put "who may use MIRA" next to "your authenticator app".
 */
export default async function SecurityPage() {
  // NOT requireAdmin(). When two-factor is compulsory this is the page every
  // un-enrolled admin is sent to, so guarding it on having enrolled would send
  // them here and immediately away again — a loop with the only door on the
  // outside. Same reasoning as /auth/mfa sitting outside the middleware
  // matcher, and it is still admin-only.
  const session = await requireAdminAllowingEnrolment();

  return (
    <>
      <PageHeader
        title="Security"
        description="Your own sign-in. These settings belong to the account you are signed in as, not to the system, so nobody can change them for you from here."
      />

      <MfaSetup email={session.email} />

      <Panel className="mt-4" title="How a session ends" bodyClassName="p-3">
        <ul className="flex max-w-3xl flex-col gap-1.5 text-[13px] leading-relaxed text-muted-foreground">
          <li>
            <strong className="text-foreground">Idle:</strong> four hours without a request signs
            you out. This is the one that catches a laptop left open.
          </li>
          <li>
            <strong className="text-foreground">Absolute:</strong> seven days from sign-in, whatever
            you have been doing. An idle timeout alone never ends a session somebody uses daily.
          </li>
          <li>
            Both are recorded as the reason on the sign-in page, because a console that signs you
            out silently is indistinguishable from one that is broken.
          </li>
        </ul>
      </Panel>

      <Panel className="mt-4" title="What is watched" bodyClassName="p-3">
        <ul className="flex max-w-3xl flex-col gap-1.5 text-[13px] leading-relaxed text-muted-foreground">
          <li>
            <strong className="text-foreground">Every export is recorded and announced.</strong> Six
            per hour per person, counted from the audit log itself, with a Lark message naming who
            took what and how many rows.
          </li>
          <li>
            <strong className="text-foreground">The audit log cannot be edited or removed.</strong>{" "}
            Append-only at the database since migration 0060, not by convention.
          </li>
          <li>
            <strong className="text-foreground">Every admin action is attributed.</strong> Role
            changes, capability overrides, prompt edits, settings, group approvals.
          </li>
        </ul>
      </Panel>
    </>
  );
}
