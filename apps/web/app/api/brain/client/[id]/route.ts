import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { getClient360 } from "@/lib/brain/client360";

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
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  let result;
  try {
    result = await getClient360(supabaseService(), params.id);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  if (!result) {
    return NextResponse.json({ error: "Client not found" }, { status: 404 });
  }

  return NextResponse.json(result);
}
