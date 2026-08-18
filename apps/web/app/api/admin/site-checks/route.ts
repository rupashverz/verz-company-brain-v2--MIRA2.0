import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/site-checks — acknowledge a finding, or put it back.
 *
 * `acknowledged_at` has existed since migration 0040 and the Site health screen
 * has always filtered on it. Nothing ever wrote it, so a finding somebody had
 * looked at and accepted came back the next day, and the next — which is how a
 * list of 517 stays a list of 517 and stops being read at all.
 *
 * ACKNOWLEDGING IS NOT FIXING, and the wording on the screen says so. It means
 * "a person has seen this and decided it needs nothing", which is exactly the
 * state most of these are in: a hosting block that drops our probes, a domain
 * the client moved away deliberately. The nightly sweep still re-checks them;
 * what stops is the pretence that nobody has looked.
 *
 * A SELECTION PER REQUEST, AND EVERY DOMAIN STILL GETS ITS OWN AUDIT ROW.
 *
 * This header used to say "one domain per request", on the reasoning that a
 * bulk button "would turn 517 individual judgements into one click nobody
 * could later account for". That reasoning was right about the risk and wrong
 * about the remedy, and the data settled it: **520 findings are outstanding**,
 * 376 of them the same kind, and acknowledging them one at a time is not a
 * safeguard — it is why the list never gets read, which is the exact failure
 * the acknowledge feature was built to end.
 *
 * What actually made the old version safe was the AUDIT ROW, not the request
 * count, so that is what is preserved: a batch writes one row per domain, each
 * naming its own finding, so "who accepted this domain, and when" still has an
 * answer per domain. The batch size travels in the payload, so the log also
 * shows it was part of a sweep rather than a considered single decision —
 * which is information the old design could not record at all.
 *
 * TWO THINGS THE BATCH REQUIRES THAT A SINGLE ACKNOWLEDGE DOES NOT:
 *
 *   A NOTE, above ten. One click over ten domains is where the reason gets
 *   lost, and "376 sites acknowledged" with no why is a worse record than 376
 *   separate rows that each say nothing. Below ten it stays optional, because
 *   demanding a sentence to accept two domains is how a control becomes
 *   something people route around.
 *
 *   AN EXPLICIT LIST. There is no "acknowledge everything" — the caller names
 *   the domains, which is what keeps this a selection rather than a blanket.
 *   The screen makes you tick them.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    domain?: string;
    domains?: unknown;
    acknowledge?: boolean;
    note?: string;
  };

  // One or many, through the same path. A separate bulk endpoint would be a
  // second place for the audit write to be forgotten.
  const domains = Array.isArray(body.domains)
    ? [...new Set(body.domains.filter((d): d is string => typeof d === "string").map((d) => d.trim()).filter(Boolean))]
    : [(body.domain ?? "").trim()].filter(Boolean);

  if (domains.length === 0) {
    return NextResponse.json({ error: "domain or domains is required" }, { status: 400 });
  }
  if (domains.length > 500) {
    return NextResponse.json(
      { error: `${domains.length} domains in one request. Acknowledge in smaller batches so the log stays readable.` },
      { status: 413 }
    );
  }

  const note = (body.note ?? "").trim();
  const NOTE_REQUIRED_ABOVE = 10;
  if (domains.length > NOTE_REQUIRED_ABOVE && !note) {
    return NextResponse.json(
      {
        error:
          `Acknowledging ${domains.length} findings at once needs a reason. One click over ten domains is where the "why" gets lost, and a batch with no reason is a worse record than no batch.`,
      },
      { status: 400 }
    );
  }

  const supabase = supabaseService();
  const acknowledge = body.acknowledge !== false;

  // Read them all first, so a domain that is not on record is reported rather
  // than silently skipped. "12 of 14 acknowledged" is a useful answer; a quiet
  // 12 that was asked for 14 is the shape of bug this repo keeps meeting.
  const { data: existing, error: readError } = await supabase
    .from("site_checks")
    .select("domain, finding, acknowledged_at")
    .in("domain", domains);
  if (readError) return NextResponse.json({ error: readError.message }, { status: 400 });

  const onRecord = new Map((existing ?? []).map((r) => [r.domain as string, r]));
  const missing = domains.filter((d) => !onRecord.has(d));
  if (onRecord.size === 0) {
    return NextResponse.json(
      { error: `No check on record for ${missing.slice(0, 3).join(", ")}` },
      { status: 404 }
    );
  }

  const found = [...onRecord.keys()];
  const { error } = await supabase
    .from("site_checks")
    .update({
      acknowledged_at: acknowledge ? new Date().toISOString() : null,
      acknowledged_by: acknowledge ? session.identity.employee?.id ?? null : null,
    })
    .in("domain", found);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  // ONE AUDIT ROW PER DOMAIN, each naming its own finding — this is what the
  // "one domain per request" rule was actually protecting, and it survives the
  // batch unchanged. `batch` records that it was part of a sweep, which the
  // single-domain design could not express at all: a considered decision about
  // one site and one of 376 taken in a stroke should not read identically a
  // year later.
  //
  // Written in parallel but awaited together, so a failure to record is
  // visible rather than swallowed. Unlike the export endpoint, the write has
  // already happened here — refusing afterwards would be theatre — so a failed
  // audit is REPORTED to the caller instead, and the response says how many
  // rows were recorded.
  const audits = await Promise.all(
    found.map((d) =>
      writeAuditLog({
        actorType: "employee",
        actorId: actorId(session),
        entityTable: "site_checks",
        // site_checks is keyed by domain, not a uuid, and entity_id is a uuid
        // column — so the domain travels in the payload where the audit page
        // renders it, rather than being forced into a column that cannot hold
        // it.
        action: "update",
        before: { domain: d, acknowledged_at: onRecord.get(d)?.acknowledged_at ?? null },
        after: {
          domain: d,
          finding: onRecord.get(d)?.finding ?? null,
          acknowledged: acknowledge,
          note: note || null,
          batch: found.length > 1 ? found.length : undefined,
        },
      })
    )
  );

  const recorded = audits.filter(Boolean).length;
  if (recorded < found.length) {
    console.error(
      `[site-checks] ${found.length - recorded} of ${found.length} audit rows failed to write`
    );
  }

  return NextResponse.json({
    ok: true,
    updated: found.length,
    recorded,
    // Named, not just counted: "2 were not on record" without saying which is
    // an answer nobody can act on.
    missing,
  });
  return NextResponse.json({ ok: true });
}
