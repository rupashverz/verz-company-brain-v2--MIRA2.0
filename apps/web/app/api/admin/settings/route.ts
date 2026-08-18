import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";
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

  const { error } = await supabase
    .from("settings")
    .update({ value, updated_by: session.identity.employee?.id ?? null })
    .eq("key", key);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  // Audited BEFORE the cache is dropped, so the record exists even if the
  // process dies between the two. The value is safe to record in full: this
  // table never holds secrets, which is the rule 0061 is built on.
  const recorded = await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: "settings",
    entityId: key,
    action: "update",
    before: { value: existing.value },
    after: { value, is_security: existing.is_security },
  });

  revalidateSettings();

  return NextResponse.json({ ok: true, audited: recorded });
}
