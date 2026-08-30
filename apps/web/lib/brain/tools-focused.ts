/**
 * ONE TOOL, ONE THING — Rupash's architecture, 2026-08-29.
 *
 * *"I do not want to create large, overlapping tools such as a `Client_360`
 * tool that retrieves everything about a client … Instead, I prefer to have
 * separate and purpose-specific tools … `Client 360` should be an AI capability
 * or workflow that orchestrates multiple specialised tools, rather than being
 * one large tool containing all the business logic."*
 *
 * So this file holds the specialists. Each function answers exactly one
 * question about one client, reads only the rows that question needs, and
 * returns only the columns that answer it. The ORCHESTRATION — deciding which
 * of them a question needs, running them together, and combining the results —
 * is the agent's job, not a tool's.
 *
 * ── WHY EACH ONE TAKES A clientId AND RESOLVES NOTHING ──────────────────────
 *
 * A tool that accepts a NAME has two responsibilities: work out who is meant,
 * then answer. That is the shape being replaced. `search_clients` already owns
 * "which client is this", so these take the id it returns.
 *
 * The honest cost is one extra model round on a cold question — search first,
 * then the specialists. It is partly paid for already: 16.A.7 fires
 * `search_clients` speculatively at request start, so the id is often warm
 * before the model asks for it. Whether that trade is worth it is not asserted
 * here; `npm run compare:tools` measures it against the old path, which is what
 * Rupash asked for before anything is deleted.
 *
 * ── WHY NOT SLICE client_360's PAYLOAD ──────────────────────────────────────
 *
 * The lazy version of this file would call `getClient360()` and return one
 * field of it. That would keep every cost the split exists to remove — the same
 * six joins, the same 10KB, on every one of six parallel calls instead of once.
 * Each function below issues its own narrow query.
 *
 * ── MONEY IS REDACTED HERE, NOT BY THE CALLER ───────────────────────────────
 *
 * `maintenance_value` and `price` both reach these results. Redaction runs on
 * the way out of each function rather than being left to `executeBrainTool`,
 * because a specialist that returns a price to a caller who then forgets to
 * redact is exactly the leak `/api/brain/client/:id` shipped with for weeks.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { redactMoney } from "./redact.ts";

/** Every specialist returns this shape, so the agent can combine them uniformly. */
export interface FocusedResult {
  /** What was asked about. Echoed so a combined answer can attribute each part. */
  clientId: string;
  /** Rows, already redacted. Never the whole client. */
  rows: Record<string, unknown>[];
  /** Present when money was withheld — the caller must be able to say so. */
  access_note?: string;
  /**
   * Stated on EVERY result, including the empty one.
   *
   * "No hosting on file" and "this client has hosting we did not fetch" are
   * different facts, and a bare empty array cannot tell them apart — the
   * distinction `result_rows` exists for at the trace layer, made explicit at
   * the payload layer because a specialist returning nothing is now an
   * ordinary outcome rather than a sign something broke.
   */
  found: number;
}

const wrap = (
  clientId: string,
  rows: Record<string, unknown>[] | null,
  canSeeMoney: boolean
): FocusedResult => {
  const safe = redactMoney({ rows: rows ?? [] } as Record<string, unknown>, canSeeMoney);
  const out = safe.data as { rows: Record<string, unknown>[] };
  return {
    clientId,
    rows: out.rows ?? [],
    found: (out.rows ?? []).length,
    ...(safe.note ? { access_note: safe.note } : {}),
  };
};

/** Errors are returned, never thrown — `executeBrainTool`'s callers expect a value. */
const fail = (message: string) => ({ error: message });

/**
 * MAINTENANCE CONTRACTS ONLY. Not credits, not hosting.
 *
 * Reads `v_maintenance_expiry` rather than `maintenance_plans` so
 * `days_until_end` comes from the one definition pinned to the Singapore day
 * (0025) instead of being recomputed here — two answers to "how many days"
 * is the drift this repo keeps paying for.
 */
export async function getMaintenance(
  supabase: SupabaseClient,
  clientId: string,
  canSeeMoney: boolean
): Promise<FocusedResult | { error: string }> {
  const { data, error } = await supabase
    .from("v_maintenance_expiry")
    .select("id, project_name, domain, plan_type, start_date, end_date, days_until_end, project_type, hosting_type, hosted_by_verz, maintenance_value")
    .eq("client_id", clientId)
    .order("end_date", { ascending: false });
  if (error) return fail(`maintenance: ${error.message}`);
  return wrap(clientId, data, canSeeMoney);
}

/**
 * SERVICE CREDITS ONLY — the man-hours, and whether they were bought or bundled.
 *
 * Same table as maintenance, a different question, and deliberately its own
 * tool: "when does the contract end" and "how many hours are left" are asked
 * separately far more often than together, and `credit_type` is meaningless
 * without the paid/free distinction that this tool exists to carry.
 *
 * NOT redacted for money: Rupash's own ruling — *"service credits balances can
 * be visible to staffs as those are not sensitive data"*. Hours are operational;
 * `contract_value` is commercial. This tool returns no money column at all, so
 * the distinction is structural rather than a redaction flag.
 */
export async function getServiceCredits(
  supabase: SupabaseClient,
  clientId: string
): Promise<FocusedResult | { error: string }> {
  const { data, error } = await supabase
    .from("v_maintenance_expiry")
    .select("id, project_name, plan_type, end_date, days_until_end, contracted_man_hours, used_man_hours, bal_man_hours, credit_type")
    .eq("client_id", clientId)
    .order("end_date", { ascending: false });
  if (error) return fail(`service_credits: ${error.message}`);
  // canSeeMoney: true is correct and not a bypass — no money column is
  // selected above, so there is nothing for redaction to remove.
  return wrap(clientId, data, true);
}

/**
 * One line type from `v_service_expiry`, which is the view that already
 * excludes rows deleted at source (0067, rule S7) — filtering in each caller
 * instead is how two screens come to disagree about whether a line is live.
 */
async function linesOfType(
  supabase: SupabaseClient,
  clientId: string,
  lineType: "domain" | "hosting" | "ssl" | "cdn",
  canSeeMoney: boolean
): Promise<FocusedResult | { error: string }> {
  const { data, error } = await supabase
    .from("v_service_expiry")
    .select("id, line_type, description, provider, domain, start_date, expires_at, days_until_expiry, status, renew_note, years_purchased, verified_at, price, currency")
    .eq("client_id", clientId)
    .eq("line_type", lineType)
    .order("expires_at", { ascending: true });
  if (error) return fail(`${lineType}: ${error.message}`);
  return wrap(clientId, data, canSeeMoney);
}

/** DOMAIN REGISTRATIONS ONLY. */
export const getDomains = (sb: SupabaseClient, id: string, money: boolean) => linesOfType(sb, id, "domain", money);
/** HOSTING ONLY. */
export const getHosting = (sb: SupabaseClient, id: string, money: boolean) => linesOfType(sb, id, "hosting", money);
/** SSL CERTIFICATES ONLY. */
export const getSsl = (sb: SupabaseClient, id: string, money: boolean) => linesOfType(sb, id, "ssl", money);
/** CDN LINES ONLY. */
export const getCdn = (sb: SupabaseClient, id: string, money: boolean) => linesOfType(sb, id, "cdn", money);

/**
 * CONTACTS ONLY.
 *
 * `is_verz_staff` is selected because a client's contact list mixed with our
 * own people reads as the client's team, and the reasoner has no other way to
 * tell them apart.
 */
export async function getContacts(
  supabase: SupabaseClient,
  clientId: string
): Promise<FocusedResult | { error: string }> {
  const { data, error } = await supabase
    .from("contacts")
    .select("id, full_name, email, phone, role, is_primary, is_verz_staff")
    .eq("client_id", clientId)
    .order("is_primary", { ascending: false });
  if (error) return fail(`contacts: ${error.message}`);
  return wrap(clientId, data, true);
}

/**
 * WEBSITES ONLY — which sites this client has, and each one's derived status.
 *
 * `v_website_status` rather than `websites`, for the same reason maintenance
 * reads its view: `site_status` is derived on read and is the only correct
 * answer to "is this site still covered".
 */
export async function getWebsites(
  supabase: SupabaseClient,
  clientId: string
): Promise<FocusedResult | { error: string }> {
  const { data: sites, error } = await supabase
    .from("websites")
    .select("id, domain, primary_url, name, technology, status")
    .eq("client_id", clientId)
    .order("domain");
  if (error) return fail(`websites: ${error.message}`);

  const { data: statuses, error: statusError } = await supabase
    .from("v_website_status")
    .select("website_id, site_status, latest_plan_end, latest_line_expiry")
    .eq("client_id", clientId);
  // A failed status read must not silently render every site as having none —
  // the 13.6.5 lesson, where a swallowed error turned an absence into a claim.
  if (statusError) return fail(`website status: ${statusError.message}`);

  const byId = new Map((statuses ?? []).map((s) => [s.website_id, s]));
  const merged = (sites ?? []).map((s) => ({ ...s, ...(byId.get(s.id) ?? {}) }));
  return wrap(clientId, merged, true);
}
