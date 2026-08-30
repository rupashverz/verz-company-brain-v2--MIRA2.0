import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getClient360 } from "@/lib/brain/client360";
import { resolveIdentity } from "@/lib/brain/access";
import { redactMoney } from "@/lib/brain/redact";
import { hasValidServiceToken } from "@/lib/auth";

// Every request must hit Supabase live. Without this, Next's default fetch
// caching (supabase-js calls fetch() under the hood) serves the *first*
// response forever — confirmed the hard way: this route kept returning a
// pre-migration-0006 row shape long after the DB was corrected, surviving
// even a schema-cache reload and a redeploy, until this was added.
export const dynamic = "force-dynamic";

/**
 * GET /api/brain/client/:id
 *
 * The "client 360" endpoint — answers "give me everything about ABC before I
 * contact them" (Maintenance Brain v1, question 9). Pulls the client record
 * plus everything that hangs off it in one call, so both the UI and the
 * reasoner's client_360 tool (lib/brain/tools.ts) can use the same read
 * instead of two divergent query shapes.
 *
 * :id may be a Supabase clients.id (uuid) or a Laravel client id — both are
 * tried so the endpoint works from either system's identifier.
 *
 * ── IT RETURNED CONTRACT VALUES TO ANYONE SIGNED IN (found 2026-08-29) ──────
 *
 * This route called `getClient360(supabaseService(), …)` and returned the
 * result verbatim: **service role, so RLS is bypassed, and no redaction and no
 * capability check of any kind.** Measured against production before fixing —
 * `contract_value`, `price` and `renewal_rate` all present, no redaction note.
 *
 * `middleware.ts` gates it, so the reachable population is "anyone with a
 * magic-link session" — which is every Verz staff member regardless of role,
 * and precisely the population `client.money` exists to keep commercial values
 * from. Roadmap 13.7 predicted this exact shape a week early: *"the eval calls
 * `redactMoney` directly, which is where the bug was, but a route that forgets
 * to call it at all would still pass."* It forgot.
 *
 * That is `client.money` gating nothing all over again — the defect CLAUDE.md
 * records as having been "decorative for two days" — in a ROUTE this time
 * rather than a table, which is why 0046's field-level fix did not cover it.
 *
 * ── THE SAME RESOLVER, NOT A SECOND ONE ─────────────────────────────────────
 *
 * Identity comes from `resolveIdentity()`, the single resolver behind
 * `/api/brain/ask`, and money from the same `redactMoney()` the tools call. A
 * parallel check here would be a second definition of who may see a price, and
 * two definitions of one permission eventually disagree.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const supabase = supabaseService();

  // A SERVICE TOKEN ATTESTS "our own infrastructure", NOT "on nobody's
  // behalf" — the distinction CLAUDE.md records as having nearly made the
  // whitelist meaningless. So a caller naming a person is asking AS that
  // person, and only a caller naming nobody is treated as machinery.
  const fromOurInfrastructure = await hasValidServiceToken(req.headers.get("x-brain-service-token"));
  const larkOpenId = req.nextUrl.searchParams.get("employeeExternalId");
  const email = req.nextUrl.searchParams.get("employeeEmail");

  const identity = await resolveIdentity(supabase, {
    larkOpenId,
    email,
    channelKey: null,
    assistantKey: null,
    isServiceCaller: fromOurInfrastructure,
  });

  if (!identity.allowed) {
    // Deliberately not the refusal prose the chat uses: this is a JSON endpoint
    // and its caller is code. 403 rather than 404 — the client may well exist,
    // and pretending otherwise would send someone hunting a data problem.
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  let result;
  try {
    result = await getClient360(supabase, params.id);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  if (!result) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  // FAILS CLOSED. `capabilities` missing or unreadable means no money, not all
  // money — the direction every other decision in this system fails.
  const canSeeMoney = identity.capabilities.has("client.money");
  const { data, note } = redactMoney(result as unknown as Record<string, unknown>, canSeeMoney);

  // The note is returned rather than dropped so a caller can tell "this client
  // has no prices" from "you were not shown them" — the same reason the tool
  // layer surfaces it.
  return NextResponse.json(note ? { ...data, access_note: note } : data);
}
