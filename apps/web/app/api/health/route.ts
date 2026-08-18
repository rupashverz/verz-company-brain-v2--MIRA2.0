import { NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";

export const dynamic = "force-dynamic";

/**
 * GET /api/health — is this thing actually working?
 *
 * DELIBERATELY UNAUTHENTICATED, and deliberately shallow. An uptime monitor
 * cannot hold a session, and a health check that needs one only ever tells you
 * about the monitor. What it must not do is leak: no counts, no names, no
 * versions, no environment. It answers whether the app is up and whether it can
 * reach its database, and nothing else.
 *
 * IT CHECKS THE DATABASE RATHER THAN ASSUMING IT. A Next.js process answers
 * fine with Supabase unreachable, so a health check that only proves the
 * process is alive reports green through the outage that matters most here —
 * every screen in this console and every answer MIRA gives is a database read.
 *
 * `head: true` with an exact count on the smallest table: one round trip, no
 * rows over the wire, and it exercises the real connection and credentials
 * rather than a ping that would pass with a revoked key.
 */
export async function GET() {
  const startedAt = Date.now();

  let database: "ok" | "unreachable" = "unreachable";
  let detail: string | null = null;

  try {
    const { error } = await supabaseService()
      .from("capabilities")
      .select("key", { count: "exact", head: true });
    if (error) {
      detail = error.message;
    } else {
      database = "ok";
    }
  } catch (err) {
    detail = err instanceof Error ? err.message : String(err);
  }

  const healthy = database === "ok";

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      database,
      // The reason is included because a monitor that says "degraded" and
      // nothing else sends somebody to read logs they may not have. It is a
      // library error string, not a query or a credential.
      ...(detail ? { detail } : {}),
      checked_in_ms: Date.now() - startedAt,
    },
    {
      status: healthy ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
}
