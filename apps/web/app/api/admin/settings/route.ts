import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { revalidateSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/settings — change one policy setting.
 *
 * ONE KEY PER REQUEST, deliberately. A form that posts the whole table makes
 * "who turned the whitelist off" into a diff somebody has to read, and half of
 * these settings decide who can reach client data.
 *
 * THE KEY MUST ALREADY EXIST. The table is seeded by migration and the route
 * only UPDATEs, so a typo cannot invent a setting nothing reads, and a caller
 * cannot write an arbitrary row into a table the reasoner consults.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as { key?: string; value?: string | null };
  const key = (body.key ?? "").trim();
  if (!key) return NextResponse.json({ error: "key is required" }, { status: 400 });

  const supabase = supabaseService();
  const { data: existing, error: readError } = await supabase
    .from("settings")
    .select("key, value, value_type, allowed_values, label, is_security")
    .eq("key", key)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!existing) return NextResponse.json({ error: `No such setting: ${key}` }, { status: 404 });

  // ---- The one setting that can lock the person changing it out ----------
  //
  // Switching BRAIN_MFA_REQUIRED to 'admins' from an account with no verified
  // factor is one click to being unable to open the console — and the way back
  // is the Supabase dashboard, which is exactly the recovery route this whole
  // feature is meant to stop depending on. The Security screen already hides
  // the control until you are enrolled; this is the boundary, that is the
  // courtesy. Same pairing as the super-admin lock in 0055.
  if (key === "BRAIN_MFA_REQUIRED" && (body.value ?? "").trim() === "admins") {
    const { data: factors, error: factorError } = await ssrForFactors().auth.mfa.listFactors();
    const enrolled = !factorError && (factors?.totp ?? []).some((f) => f.status === "verified");
    if (!enrolled) {
      return NextResponse.json(
        {
          error:
            "Set up your own authenticator first. Making two-factor compulsory from an account that has none would lock you out of this console on the next page load, and the only way back would be removing the factor from the Supabase dashboard.",
        },
        { status: 409 }
      );
    }
  }

  // Empty means "hand it back to the environment", which is the undo for every
  // change here and the reason `value` is nullable rather than defaulted.
  const raw = (body.value ?? "").trim();
  const value = raw === "" ? null : raw;

  // An enum is checked against its OWN allowed list, read from the row rather
  // than from a constant in this file — otherwise adding a value in a migration
  // means remembering to add it here too, and the two drift.
  if (value !== null && existing.value_type === "enum") {
    const allowed = (existing.allowed_values ?? []) as string[];
    if (allowed.length && !allowed.includes(value)) {
      return NextResponse.json(
        { error: `${existing.label} must be one of: ${allowed.join(", ")}` },
        { status: 400 }
      );
    }
  }
  if (value !== null && existing.value_type === "boolean" && !["true", "false"].includes(value)) {
    return NextResponse.json({ error: `${existing.label} must be true or false` }, { status: 400 });
  }
  // ── 0190 — 'number', validated in the change that introduces it ──────────
  //
  // Before this, exactly two value types were checked and everything else fell
  // through as free text. A target stored as "ten" would have saved without
  // complaint and then read as zero for ever: a control that looks configured
  // and is not, which is the failure this repository has now recorded four
  // times (`client.money` gating nothing, three `channels.config` keys with no
  // reader, a provider switched on with no key, a tier with no rows).
  //
  // So the type and its validator arrive together, the same rule CLAUDE.md
  // states for a config KEY and its reader.
  //
  // Whole numbers only, and non-negative. Every numeric setting this system
  // has is a count of something — people, questions — and there is no such
  // thing as 2.5 people or -3 questions. Rejecting those here is cheaper than
  // every reader having to decide what they would mean.
  if (value !== null && existing.value_type === "number" && !/^\d+$/.test(value.trim())) {
    return NextResponse.json(
      { error: `${existing.label} must be a whole number, zero or greater.` },
      { status: 400 }
    );
  }

  // The write and its audit row are one Postgres transaction (0076): if the
  // audit insert fails, the value change rolls back with it, rather than the
  // two-statement gap this route used to carry — a crash between them used to
  // mean the setting changed with no record of who did it or why. The value
  // is safe to record in full: this table never holds secrets, the rule 0061
  // is built on.
  const { data: rpcResult, error } = await supabase.rpc("admin_audited_write", {
    p_action: "update",
    p_table: "settings",
    p_where: { key },
    p_set: { value, updated_by: session.identity.employee?.id ?? null },
    p_actor_type: "employee",
    p_actor_id: actorId(session),
    p_entity_table: "settings",
    p_entity_id: key,
    p_audit_action: "update",
    p_before: { value: existing.value },
    p_after: { value, is_security: existing.is_security },
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  const recorded = Boolean(rpcResult?.audit_id);

  revalidateSettings();

  return NextResponse.json({ ok: true, audited: recorded });
}

/**
 * A client running as the SIGNED-IN PERSON, not as the service role.
 *
 * The factor list must be read as them: "does this account have an
 * authenticator" is a question about the caller, and asking it with the
 * service role would answer for whoever the key belongs to.
 */
function ssrForFactors() {
  const cookieStore = cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {},
      },
    }
  );
}
