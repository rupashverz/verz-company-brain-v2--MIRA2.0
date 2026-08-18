"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, ShieldAlert, Trash2 } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { Input } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { whenDate } from "@/lib/ui";

interface Factor {
  id: string;
  friendly_name?: string;
  status: string;
  created_at: string;
}

/**
 * Two-factor enrolment, on Supabase's own MFA rather than an invention.
 * Roadmap §2.12.1.
 *
 * WHY IT MATTERS HERE. Sign-in is a magic link, which is possession of an
 * inbox and nothing else. Anyone who can read the mailbox — a forwarding rule,
 * a shared device, a compromised Google account — is an administrator of a
 * system holding thousands of client contacts and every contract value Verz
 * has. TOTP adds a factor the mailbox does not carry.
 *
 * ENROLMENT IS OPT-IN AND ENFORCEMENT FOLLOWS ENROLMENT, deliberately and in
 * that order. Middleware requires the second factor only from people who have
 * a verified one, so switching this on cannot lock out 126 people, and cannot
 * lock out the administrator who would have to fix it. Making it mandatory is a
 * separate decision with a separate switch, and it belongs after at least one
 * person has been through the flow.
 *
 * EVERYTHING HERE RUNS AS THE USER, not the service role. Enrolling a factor
 * for somebody else is not a thing an admin console should be able to do, and
 * the browser client makes that structural rather than a matter of care.
 */
export function MfaSetup({ email }: { email: string | null }) {
  // Constructed lazily, never in the component body. A client component's
  // body still runs during prerendering, so building this page without
  // credentials — which is what CI does deliberately — would throw. See the
  // comment in .github/workflows/ci.yml: "anything that reads Supabase config
  // has to do it at request time, not at module load".
  const client = () => supabaseBrowser();
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();

  const [factors, setFactors] = useState<Factor[] | null>(null);
  const [enrolling, setEnrolling] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const { data, error } = await client().auth.mfa.listFactors();
    if (error) {
      toast.error(error.message);
      setFactors([]);
      return;
    }
    setFactors((data?.totp ?? []) as Factor[]);
  }

  useEffect(() => {
    void load();
    // The client is recreated per render by supabaseBrowser(); loading once on
    // mount is the intent, so the dependency list is deliberately empty.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function startEnrol() {
    setBusy(true);
    try {
      const { data, error } = await client().auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Company Brain (${whenDate(new Date().toISOString())})`,
      });
      if (error) throw new Error(error.message);
      setEnrolling({
        id: data.id,
        qr: data.totp.qr_code,
        secret: data.totp.secret,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function finishEnrol() {
    if (!enrolling) return;
    setBusy(true);
    try {
      const { data: challenge, error: cErr } = await client().auth.mfa.challenge({
        factorId: enrolling.id,
      });
      if (cErr) throw new Error(cErr.message);
      const { error: vErr } = await client().auth.mfa.verify({
        factorId: enrolling.id,
        challengeId: challenge.id,
        code: code.trim(),
      });
      // A wrong code must NOT leave a half-enrolled factor behind: an
      // unverified factor is invisible to listFactors' totp list but still
      // counts against re-enrolment, which is how somebody ends up unable to
      // start again and unable to finish.
      if (vErr) throw new Error(vErr.message);

      setEnrolling(null);
      setCode("");
      toast.success("Two-factor authentication is on. You will be asked for a code at next sign-in.");
      await load();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancelEnrol() {
    if (!enrolling) return;
    // Clean up the unverified factor rather than abandoning it.
    await client().auth.mfa.unenroll({ factorId: enrolling.id }).catch(() => {});
    setEnrolling(null);
    setCode("");
    await load();
  }

  async function remove(f: Factor) {
    const ok = await confirmAction({
      title: "Turn off two-factor authentication?",
      destructive: true,
      confirmLabel: "Turn it off",
      consequences: [
        "Sign-in goes back to a magic link alone, which is possession of your inbox and nothing more.",
        "Anyone who can read that mailbox becomes an administrator of this system.",
        "You can enrol again at any time, but the current authenticator entry stops working.",
      ],
      typeToConfirm: "turn off",
    });
    if (!ok) return;

    setBusy(true);
    try {
      const { error } = await client().auth.mfa.unenroll({ factorId: f.id });
      if (error) throw new Error(error.message);
      toast.success("Two-factor authentication is off.");
      await load();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const verified = (factors ?? []).filter((f) => f.status === "verified");

  return (
    <Panel
      title="Two-factor authentication"
      description="Enrolment is per person and opt-in. The second factor is required only from people who have one, so switching it on cannot lock anybody out."
      bodyClassName="p-3"
      actions={
        verified.length ? (
          <Badge tone="success">
            <ShieldCheck className="size-3" /> on
          </Badge>
        ) : (
          <Badge tone="warning">
            <ShieldAlert className="size-3" /> off
          </Badge>
        )
      }
    >
      {factors === null && <p className="text-[13px] text-muted-foreground">Checking…</p>}

      {factors !== null && verified.length === 0 && !enrolling && (
        <>
          <Callout tone="warning" className="mb-3">
            Sign-in for <strong>{email ?? "this account"}</strong> is a magic link, which is
            possession of an inbox and nothing more. Anyone who can read that mailbox is an
            administrator of a system holding thousands of client contacts and every contract value
            on file.
          </Callout>
          <Button size="sm" onClick={startEnrol} disabled={busy}>
            {busy ? "Starting…" : "Set up an authenticator app"}
          </Button>
        </>
      )}

      {enrolling && (
        <div className="flex flex-col gap-3">
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Scan this with an authenticator app, then type the six-digit code it shows. Nothing is
            enforced until that code is accepted, so a half-finished setup cannot lock you out.
          </p>
          {/* Supabase returns the QR as a data URI, so nothing is fetched from
              anywhere and the CSP needs no exception. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={enrolling.qr}
            alt="Two-factor setup QR code"
            className="size-44 rounded-md border bg-white p-2"
          />
          <div className="text-xs text-muted-foreground">
            Cannot scan? Enter this key by hand:{" "}
            <code className="select-all text-foreground">{enrolling.secret}</code>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Six-digit code from your authenticator app"
              className="w-28 text-center tracking-widest"
            />
            <Button size="sm" onClick={finishEnrol} disabled={busy || code.trim().length < 6}>
              {busy ? "Checking…" : "Turn it on"}
            </Button>
            <Button size="sm" variant="ghost" onClick={cancelEnrol} disabled={busy}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {verified.length > 0 && (
        <div className="flex flex-col gap-2">
          {verified.map((f) => (
            <div key={f.id} className="flex flex-wrap items-center gap-2 text-[13px]">
              <ShieldCheck className="size-4 text-success" />
              <span>{f.friendly_name ?? "Authenticator app"}</span>
              <span className="text-xs text-muted-foreground">
                added {whenDate(f.created_at)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-danger"
                disabled={busy}
                onClick={() => remove(f)}
              >
                <Trash2 className="size-3.5" /> Turn off
              </Button>
            </div>
          ))}
          <p className="text-xs leading-relaxed text-muted-foreground">
            You will be asked for a code after each sign-in. Losing the authenticator means signing
            in is no longer possible without removing the factor from Supabase directly, so keep a
            recovery route in mind before this is made mandatory for everybody.
          </p>
        </div>
      )}
    </Panel>
  );
}
