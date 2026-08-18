import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi, actorId } from "@/lib/admin/guard";
import { requireRecentMfa } from "@/lib/admin/step-up";
import { writeAuditLog } from "@/lib/audit";
import { sendMessage } from "@/lib/integrations/lark";
import { renderTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";
// A full table can be 30,000 rows. Paging through it and serialising takes
// longer than the platform default.
export const maxDuration = 120;

/**
 * GET /api/admin/export?table=clients&format=csv
 *
 * Rupash asked for import/export in the console. This is the export half — see
 * the Platform screen for why the import half is deliberately not a generic
 * CSV upload.
 *
 * AN ALLOWLIST, NOT "ANY TABLE". The obvious implementation takes a table name
 * and selects from it, which turns an admin endpoint into a way to read
 * anything the service role can reach — including `audit_logs` (every
 * before/after ever recorded) and any table added later that nobody thought
 * about in this context. The set below is the tables the console already
 * displays, so exporting one gives away nothing the same person cannot already
 * read on screen.
 *
 * EVERY EXPORT IS AUDITED. This is the one endpoint whose whole purpose is
 * moving client data out of the system — names, emails, phone numbers,
 * contract values — and "who took a copy of the client list, and when" is a
 * question worth being able to answer.
 */
const EXPORTABLE: Record<string, string> = {
  clients: "id, name, status, created_at, updated_at",
  websites: "id, client_id, name, primary_url, domain, created_at",
  contacts: "id, client_id, full_name, email, phone, role, is_primary",
  maintenance_plans:
    "id, client_id, plan_type, project_name, project_url, start_date, end_date, man_hours, used_man_hours, bal_man_hours, maintenance_value, project_manager",
  service_lines: "id, client_id, website_id, line_type, description, provider, expires_at, status, price, currency",
  tickets: "id, client_id, freshdesk_ticket_id, subject, status, priority, category, created_at, resolved_at, source_updated_at",
  employees: "id, full_name, email, role_key, active, is_super_admin, last_seen_at, created_at",
  knowledge_documents: "id, doc_type, title, source, source_url, tags, created_at, updated_at",
  ai_conversations: "id, channel, question, answer, model_used, latency_ms, cost_usd, rating, created_at",
  audit_logs: "id, actor_type, actor_id, entity_table, entity_id, action, created_at",
};

/** RFC 4180 enough: quote everything, double the quotes inside. */
function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    return `"${s.replace(/"/g, '""')}"`;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
}

/**
 * The export itself. Both entry points come through here, so the step-up
 * challenge, the throttle, the audit row and the alert are written once and
 * cannot drift apart — an exported-rows endpoint with two copies of "is this
 * allowed" is how one of them ends up missing the control.
 */
async function runExport(
  req: NextRequest,
  table: string,
  format: "csv" | "json",
  /** null = the whole table. Otherwise exactly these rows, in this order. */
  ids: string[] | null
) {
  // One gate for every admin route, carrying the capability check AND the
  // cross-site check the console never had (§2.10.1.3, §2.10.1.6). Written once
  // so a route added later cannot ship a subtly different version of either.
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  // ---- Step up ------------------------------------------------------------
  //
  // The throttle and the alert below are DETECTION: they tell you afterwards,
  // and they slow a runaway down. This is the control. A borrowed session or a
  // stolen cookie can do everything else in this console and cannot take the
  // client list without the authenticator in somebody's pocket.
  //
  // A no-op for anybody who has not enrolled, exactly like the middleware
  // check, so it cannot lock out the administrator who would have to undo it.
  const stepUp = await requireRecentMfa(15);
  if (!stepUp.ok) {
    return NextResponse.json({ error: stepUp.message }, { status: 401 });
  }

  // ---- Throttle -----------------------------------------------------------
  //
  // This endpoint will hand over 50,000 rows of client names, emails, phone
  // numbers and contract values to anyone holding a live admin cookie. It was
  // audited, which answers "who took a copy" afterwards, and nothing at all
  // limited or noticed it while it happened.
  //
  // Counted from the AUDIT LOG rather than a counter table, because the audit
  // row is written by this same route and is now append-only (0060) — so the
  // thing doing the limiting cannot be quietly reset, and there is no second
  // place for the two to disagree about how many exports happened.
  const actor = actorId(session);
  const since = new Date(Date.now() - 60 * 60_000).toISOString();
  const { count: recentExports } = await supabaseService()
    .from("audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("actor_id", actor)
    .eq("entity_id", "export")
    .gte("created_at", since);

  const EXPORTS_PER_HOUR = Number(process.env.BRAIN_EXPORTS_PER_HOUR) || 6;
  if ((recentExports ?? 0) >= EXPORTS_PER_HOUR) {
    return NextResponse.json(
      {
        error:
          "That is " + recentExports + " exports in the last hour, which is the limit. " +
          "Bulk export is the clearest way client data leaves this system, so it is rate " +
          "limited rather than merely recorded. Try again later, or raise " +
          "BRAIN_EXPORTS_PER_HOUR deliberately.",
      },
      { status: 429 }
    );
  }

  const columns = EXPORTABLE[table];
  if (!columns) {
    return NextResponse.json(
      { error: `Not exportable. Available: ${Object.keys(EXPORTABLE).join(", ")}` },
      { status: 400 }
    );
  }

  const supabase = supabaseService();
  const rows: Record<string, unknown>[] = [];
  // Paginated, because a plain .select() stops at 1000 rows with no warning and
  // an export that silently drops everything past the first thousand is worse
  // than no export — it looks complete.
  if (ids) {
    // THE SCREEN DECIDES WHAT IS IN THE FILE, not a second copy of its filter.
    //
    // "Export what I am looking at" is the obvious feature and the obvious
    // implementation is wrong: teach this route to apply the same search and
    // filters the list screen applies, and you now have two implementations of
    // "which rows match", which drift. This repo has paid for that shape four
    // times — most recently the day before this was written, when the Clients
    // screen and the ⌘K palette briefly disagreed about how to find a client.
    //
    // So the page sends the ids it already resolved. The file cannot disagree
    // with the screen, because the screen is where the matching happened.
    //
    // Chunked, because a PostgREST `in` list has a URL length limit long
    // before it has a row limit.
    for (let i = 0; i < ids.length; i += 500) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .in("id", ids.slice(i, i + 500));
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    }
  } else {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table).select(columns).range(from, from + 999);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
      if (!data || data.length < 1000) break;
      // A hard ceiling so one request cannot try to serialise the whole
      // database into memory. 50,000 rows covers every table here except
      // tickets, which is noted on the screen.
      if (rows.length >= 50_000) break;
    }
  }

  const recorded = await writeAuditLog({
    actorType: "employee",
    actorId: actorId(session),
    entityTable: table,
    entityId: "export",
    // `action` is constrained to create / update / delete /
    // ai_action_executed. An export is a READ, and adding a fifth value means a
    // migration and a check-constraint change for a row nobody filters by
    // action. Recorded against the entity it touched with the operation named
    // in the payload instead — the audit page renders `after`, so it reads as
    // "export, 2,949 rows, csv" either way.
    action: "update",
    after: {
      operation: "export",
      rows: rows.length,
      format,
      // Whole table or a filtered view — the difference matters when reading
      // the log later. "2,949 rows" and "12 rows somebody had searched for"
      // are very different events wearing the same word.
      scope: ids ? "selection" : "whole table",
      step_up: stepUp.reason,
    },
  });

  // NO RECORD, NO EXPORT. This is the one endpoint whose whole job is moving
  // client names, emails, phone numbers and contract values out of the system,
  // and the audit row is the only thing that makes that reviewable afterwards.
  // Serving the file anyway would produce the single worst outcome available
  // here: the data left, and nothing says so. Refusing is recoverable — the
  // admin sees why and can try again once the log is writable.
  if (!recorded) {
    return NextResponse.json(
      {
        error:
          "Export refused: the audit entry could not be written, and an unrecorded export of client data is not something this endpoint will do. Check the audit_logs table and try again.",
      },
      { status: 503 }
    );
  }

  // ---- Tell somebody ------------------------------------------------------
  //
  // An audit row answers the question afterwards, if anyone thinks to ask it.
  // A message arrives whether or not they do, which is the difference between
  // a record and a control. A Lark outage must not stop a legitimate export,
  // and it must not be silent either — hence caught and logged rather than
  // thrown or ignored.
  // Env var first, then the super admin's own Lark id from the directory.
  //
  // R22 asked Rupash to set LARK_ALERT_OPEN_ID, which was a task created by
  // this code rather than by the problem: the id is already on his employee
  // record, put there by the Lark sync, and the console has been showing it on
  // the People screen all along. An alert that silently does nothing until
  // somebody sets a variable is an alert that does nothing.
  //
  // Only when there is exactly ONE super admin. With two, "the admin" is
  // ambiguous and picking the first row would send security alerts to whoever
  // sorts first, so it stays silent and says so rather than guessing.
  let alertTarget = process.env.LARK_ALERT_OPEN_ID ?? null;
  if (!alertTarget) {
    const { data: admins } = await supabaseService()
      .from("employees")
      .select("lark_open_id")
      .eq("is_super_admin", true)
      .not("lark_open_id", "is", null);
    if ((admins ?? []).length === 1) {
      alertTarget = admins![0].lark_open_id as string;
    } else {
      console.error(
        `[export] no LARK_ALERT_OPEN_ID and ${(admins ?? []).length} super admins with a Lark id; not guessing who to alert`
      );
    }
  }
  if (alertTarget) {
    try {
      // Rendered from the template rather than a string literal here, so the
      // wording is editable without a deploy (0063). A missing template
      // means no alert rather than a made-up one: silently inventing wording
      // because a row was renamed is worse than sending nothing and logging
      // it, and the throttle and the audit row still applied either way.
      const message = await renderTemplate("export_alert", {
        who: session.email ?? actor,
        rows: rows.length.toLocaleString(),
        table,
        format: format.toUpperCase(),
      });
      if (message?.enabled) {
        await sendMessage(alertTarget, message.body, "open_id");
      } else {
        console.error("[export] no enabled export_alert template; nothing announced");
      }
    } catch (err) {
      console.error("[export] alert failed, export still served", err);
    }
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const body = format === "json" ? JSON.stringify(rows, null, 1) : toCsv(rows);
  return new NextResponse(body, {
    headers: {
      "Content-Type": format === "json" ? "application/json" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="verz-${table}${ids ? "-selection" : ""}-${stamp}.${format}"`,
      // Never let a proxy or the browser keep a copy of a client list.
      "Cache-Control": "no-store, private",
    },
  });
}

/** GET /api/admin/export?table=clients&format=csv — the whole table. */
export async function GET(req: NextRequest) {
  const table = req.nextUrl.searchParams.get("table") ?? "";
  const format = req.nextUrl.searchParams.get("format") === "json" ? "json" : "csv";
  return runExport(req, table, format, null);
}

/**
 * POST /api/admin/export — exactly the rows a screen is showing.
 *
 * A POST rather than a long query string: a filtered client list can be
 * thousands of ids, and a URL that long is rejected by proxies before it
 * reaches us. It also keeps the id list out of access logs, which is the
 * right place for it not to be.
 *
 * CAPPED AT 5,000 IDS. Beyond that a "filtered view" is not a view, it is the
 * table, and the whole-table export already exists and is paginated for it.
 * The cap refuses loudly rather than truncating — a file that silently stops
 * at 5,000 rows looks complete, which is the failure this endpoint's own
 * pagination comment exists to prevent.
 */
export async function POST(req: NextRequest) {
  let body: { table?: string; format?: string; ids?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const table = (body.table ?? "").trim();
  const format = body.format === "json" ? "json" : "csv";
  const ids = Array.isArray(body.ids) ? body.ids.filter((v): v is string => typeof v === "string") : null;

  if (!ids || ids.length === 0) {
    return NextResponse.json(
      { error: "No rows selected. Use GET for the whole table." },
      { status: 400 }
    );
  }
  if (ids.length > 5_000) {
    return NextResponse.json(
      {
        error:
          `That is ${ids.length.toLocaleString()} rows, and this endpoint exports a filtered view rather than a table. Narrow the search, or use the whole-table export on Platform → Backups & export, which is paginated for it.`,
      },
      { status: 413 }
    );
  }

  return runExport(req, table, format, ids);
}
