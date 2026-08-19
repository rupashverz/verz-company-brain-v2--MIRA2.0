import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/site-monitor-key — generate (or rotate) one site's key.
 *
 * ONE BUTTON, REPLACING A TERMINAL COMMAND AND THREE COPY-PASTES. The old
 * arrangement had a single shared `SITE_CHECK_FORM_SECRET` that had to be
 * added to Vercel's environment, the repository's Actions secrets and
 * .env.local — three systems, two of which take effect at different moments,
 * and the third of which lives on a laptop this console cannot reach at all.
 * A key stored here is read straight from Postgres, which all three runtimes
 * already have credentials for, so it needs adding nowhere else.
 *
 * IT IS ALSO ONE KEY PER SITE, WHICH IS THE MORE IMPORTANT HALF. The shared
 * secret sat in plaintext in every client's wp-config.php — readable by the
 * client, their next developer and their host — and opened the exemption on
 * every OTHER client site too. Per-site keys mean a leak reaches exactly one
 * site, the one it came from.
 *
 * THE VALUE IS RETURNED EXACTLY ONCE, on creation, and is never readable
 * again through this API. Not because the database hides it — the service role
 * can read the row — but because an endpoint that hands back an existing key
 * on request is a much larger target than one that only ever mints a new one.
 * Lost it? Rotate: the cost is one paste into that site's wp-config.php, which
 * is the same paste the first key needed.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  let body: { domain?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const domain = (body.domain ?? "").trim().toLowerCase();
  if (!domain) return NextResponse.json({ error: "domain is required" }, { status: 400 });

  const supabase = supabaseService();

  // The key hangs off a watched site (FK, cascade on delete), so the site has
  // to exist first. Refusing here beats a foreign-key error the screen would
  // have to translate.
  const { data: site, error: readError } = await supabase
    .from("site_watchlist")
    .select("domain")
    .eq("domain", domain)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });
  if (!site) {
    return NextResponse.json(
      { error: `${domain} is not on the watchlist. Add it first, then generate its key.` },
      { status: 404 }
    );
  }

  const { data: existing } = await supabase
    .from("site_monitor_keys")
    .select("domain")
    .eq("domain", domain)
    .maybeSingle();

  // 32 bytes of CSPRNG, hex. Same shape the runbook's terminal command
  // produced, so a key generated either way is interchangeable.
  const secret = randomBytes(32).toString("hex");

  const row = {
    domain,
    secret,
    created_by: session.identity.employee?.id ?? null,
    rotated_at: existing ? new Date().toISOString() : null,
  };

  // Audited as one transaction (0076). Rotating a key is a security event —
  // it silently stops the previous value working on that site until somebody
  // updates wp-config.php — so "who rotated this and when" has to be
  // answerable. The SECRET ITSELF IS NEVER IN THE AUDIT PAYLOAD: audit_logs is
  // append-only (0060) and is backed up, so a secret written there could never
  // be removed.
  const { error } = existing
    ? await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "site_monitor_keys",
        p_where: { domain },
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_monitor_keys",
        p_entity_id: domain,
        p_audit_action: "update",
        p_after: { domain, operation: "key rotated" },
      })
    : await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "site_monitor_keys",
        p_where: {},
        p_set: row,
        p_actor_type: "employee",
        p_actor_id: actorId(session),
        p_entity_table: "site_monitor_keys",
        p_entity_id: domain,
        p_audit_action: "create",
        p_after: { domain, operation: "key created" },
      });

  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  return NextResponse.json({
    ok: true,
    domain,
    rotated: Boolean(existing),
    secret,
    // Handed back ready to paste, because the failure this avoids is somebody
    // pasting the key without the surrounding PHP and wondering why nothing
    // works.
    snippet: `define( 'VERZ_HEALTH_SECRET', '${secret}' );`,
  });
}
