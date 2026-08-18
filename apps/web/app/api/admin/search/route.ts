import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin/guard";
import { searchEverything } from "@/lib/admin/search";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/search?q= — what the ⌘K palette shows.
 *
 * GUARDED LIKE EVERY OTHER ADMIN ROUTE, and that is not a formality here. This
 * endpoint answers "which of our clients are called X" and "who works here",
 * over 3,543 client records and 126 people. A search box is the shape of
 * endpoint that gets built without a guard because it "only reads" — and this
 * one reads the two things the whole access-control layer exists to protect.
 *
 * IT RETURNS NAMES AND NOTHING ELSE. No contract values, no contact details, no
 * ticket text: a palette needs enough to recognise the right row and go there,
 * and the destination screens already apply their own redaction. Sending more
 * would put commercial data through a path with no capability check of its
 * own, which is exactly how `client.money` came to be decorative for two days.
 *
 * NO AUDIT ROW PER KEYSTROKE, deliberately. This fires on every few characters
 * typed; writing an audit entry each time would bury every real decision in the
 * log under thousands of "somebody typed 'ca'" rows, and an audit trail nobody
 * can read is not one. Opening a record is what gets recorded, on the screen
 * that opens it.
 */
export async function GET(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;

  const q = req.nextUrl.searchParams.get("q") ?? "";

  try {
    const result = await searchEverything(q);
    return NextResponse.json(result);
  } catch (err) {
    // A failed search must say so rather than returning an empty list. "Found
    // nothing" and "could not look" are different answers, and this repo has
    // paid four times for code that treated them as the same.
    console.error("[admin/search] failed", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed" },
      { status: 500 }
    );
  }
}
