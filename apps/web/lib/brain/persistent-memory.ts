import type { SupabaseClient } from "@supabase/supabase-js";
// 16.F.14. Type-only, same as the SupabaseClient import above — erased by
// Node's type-stripping, so this adds no runtime dependency on access.ts (and
// therefore none on settings.ts/supabase.ts, which access.ts imports as
// values). See access.ts's header for what CapabilitySet/ToolNameSet are.
import type { ToolNameSet } from "./access.ts";

/**
 * §16.E.18 — PERSISTENT memory: a standing fact about a PERSON or ENTITY that
 * survives every future conversation, indefinitely. NOT session memory
 * (16.E.17, `session-memory.ts`, dies with one conversation) and NOT the
 * learning store (16.E.1-16.E.16, gated, would mine hundreds of
 * conversations to DISCOVER a pattern automatically). This file is the
 * STORAGE + RETRIEVAL mechanism for a fact that already exists — however it
 * was produced — never the mechanism that produces one. See migration
 * 0151's header for the full grounding (the live re-measurement, the
 * store-kind mapping onto §16.E.4's five stores, why entity is three real
 * FKs and not a generic bucket, the cost-shape analysis). This file is the
 * implementation of what that migration decided.
 *
 * ── SCOPE, RESTATED HERE BECAUSE IT IS THE MOST IMPORTANT LINE IN THE FILE ──
 *
 * Nothing in this module reads `ai_conversations` in bulk, clusters
 * anything, or infers a pattern from repeated questions. `findPersistentMemory`
 * reads exactly the rows already stored against one entity. Producing a NEW
 * row is either a human, through `lib/brain/teaching.ts`'s `writeMemory()`
 * (the correction channel's "memory" destination, wired for the first time
 * against this table), or — later, if 16.E.2/16.E.3 are ever un-gated — an
 * automated candidate that still goes through the same insert path and the
 * same CHECK constraints. Neither this file nor teaching.ts's writer
 * "discovers" anything from raw history.
 *
 * ── THE PERMISSION RE-CHECK: THE SAME PROPERTY session-memory.ts PROVES,
 *    PROVEN THE SAME WAY, BECAUSE THE HAZARD IS ARGUABLY WORSE HERE ─────────
 *
 * session-memory.ts's own header: "a follow-up must not resolve against a
 * previous turn the asker would not be allowed to ask today." That already
 * bites within one conversation's lifetime (minutes). A persistent memory
 * can sit on this table for months — a role change, a deactivation, a
 * capability revoked, all become MORE likely the longer a row survives, not
 * less. So `resolvePersistentMemoryAccess` below re-derives the decision
 * from the CURRENT asker's CURRENT rights on every single read, never from
 * whatever was true when `recorded_at` was stamped. 16.E.18.2's own words:
 * "a remembered permission is the dangerous case."
 *
 * TWO DIFFERENT GATES FOR TWO DIFFERENT KINDS OF SENSITIVITY, not one rule
 * reused twice:
 *
 *   client / website memory   Gated on the same signal session-memory.ts
 *                              already reuses: is `client_360` (equivalently
 *                              `website_360`/`find_client`/`search_clients`
 *                              — verified live via `assistant_tools` that all
 *                              four map to the SAME `client.records`
 *                              capability, scripts/memory-measure.mjs) in the
 *                              CURRENT asker's own `allowedToolNames()` set.
 *                              Reusing the tool-name signal, rather than a
 *                              second capability-shaped parameter, means a
 *                              caller that already computed `allowedTools`
 *                              for session-memory.ts's own resolver can pass
 *                              the identical value here with no second
 *                              lookup. `undefined` means "unfiltered" —
 *                              copied verbatim from session-memory.ts's own
 *                              contract for a service caller / allow_all
 *                              mode, which already sees every tool result
 *                              today, so a memory drawn from the same data
 *                              is no wider a grant than the live call it
 *                              summarises.
 *
 *   employee memory            A DIFFERENT question: not "can this asker see
 *                              client records" but "may this asker see a
 *                              behavioural note about a COLLEAGUE" — no
 *                              brain TOOL maps to that at all (`admin` is a
 *                              console/route capability, not one of the nine
 *                              tools offered to the model — checked live
 *                              against `assistant_tools`, zero rows carry
 *                              `permission_key`s resolving to `admin`). So
 *                              this gate is: the SUBJECT sees their own
 *                              record unconditionally (this is what makes
 *                              "this person always asks about their own
 *                              clients" usable AT ALL — the one asker it is
 *                              most useful for is exactly the one always
 *                              allowed to see it), and anyone else needs the
 *                              `admin` capability — the same bar this
 *                              codebase already sets for every other
 *                              per-person console screen (People, audit
 *                              history). A service caller's `isAdmin` is
 *                              true because `ALL_CAPABILITIES` (access.ts)
 *                              already includes `admin` for exactly that
 *                              population — not a special case added here.
 *
 * ── PROVEN ADVERSARIALLY, THE SAME SHAPE AS 16.E.17.2 ────────────────────────
 *
 * `evals/persistent-memory.mjs` proves both gates in memory exhaustively,
 * then against REAL identities and REAL, live-resolved capabilities: Rupash
 * (admin, client.records) sees an employee-kind memory about someone else
 * and a client-kind memory; the real `viewer` role's real (client-records-
 * free, non-admin) tool set — the SAME role 16.E.17.2's own proof used, for
 * the same reason: a role with zero real employees assigned today is still
 * a real, live-computed capability set, not a fixture — is refused both.
 *
 * ── RAW-NODE LOADABLE ────────────────────────────────────────────────────
 *
 * Same discipline as session-memory.ts, episodes.ts, truth-hierarchy.ts: no
 * path aliases, `.ts` extensions on relative imports (this file imports
 * nothing but two types), no enums, no parameter properties. The
 * `SupabaseClient` import is type-only and erased by Node 24's type
 * stripping, so `evals/persistent-memory.mjs` loads this directly. The
 * `ToolNameSet` import from `./access.ts` (16.F.14) is the same: type-only,
 * erased, so it adds no runtime dependency on access.ts's own
 * settings.ts/supabase.ts imports.
 */

export const MEMORY_STORE_KINDS = ["belief", "memory"] as const;
export type MemoryStoreKind = (typeof MEMORY_STORE_KINDS)[number];

export const MEMORY_ENTITY_KINDS = ["client", "website", "employee"] as const;
export type MemoryEntityKind = (typeof MEMORY_ENTITY_KINDS)[number];

/** The tool whose presence in `allowedTools` stands in for "may see client
 *  and website records" — see header. Exported so a caller/eval can assert
 *  it against `assistant_tools` rather than re-typing the string. */
export const CLIENT_RECORDS_TOOL = "client_360";

/** A row as stored — the shape `findPersistentMemory` returns, and the
 *  shape `resolvePersistentMemoryAccess` decides about. */
export interface PersistentMemoryRow {
  id: string;
  storeKind: MemoryStoreKind;
  entityKind: MemoryEntityKind;
  clientId: string | null;
  websiteId: string | null;
  subjectEmployeeId: string | null;
  content: string;
  sourceOrigin: string;
  recordedByEmployeeId: string | null;
  recordedByHint: string | null;
  sourceTeachingCorrectionId: string | null;
  sourceConversationId: string | null;
  observedAt: string | null;
  recordedAt: string;
  active: boolean;
}

/** Who is asking, right now — never who was asking when a row was written. */
export interface CurrentAsker {
  employeeId: string | null;
  /** Same contract as session-memory.ts's `resolveSessionReference`:
   *  `undefined` means "no filtering" (service caller / allow_all). */
  allowedTools: ToolNameSet | undefined;
  /** `identity.capabilities.has("admin")` for the CURRENT asker. A service
   *  caller is `true` because `ALL_CAPABILITIES` already includes `admin`. */
  isAdmin: boolean;
}

/**
 * THE DECISION — pure, no I/O, exhaustively provable in memory. Given one
 * stored row and the CURRENT asker's CURRENT rights, decide whether it may
 * be surfaced. See header for why client/website and employee use different
 * gates.
 */
export function resolvePersistentMemoryAccess(
  row: Pick<PersistentMemoryRow, "entityKind" | "subjectEmployeeId">,
  current: CurrentAsker
): boolean {
  if (row.entityKind === "employee") {
    if (current.employeeId && row.subjectEmployeeId === current.employeeId) return true;
    return current.isAdmin;
  }
  // client or website.
  if (!current.allowedTools) return true; // unfiltered — see header.
  return current.allowedTools.has(CLIENT_RECORDS_TOOL);
}

/**
 * Pure. Turns already-permitted rows into the block a caller would append to
 * a question — same shape as session-memory.ts's `buildSessionContextLine`
 * and the escalation prompt block: instructive, never asserting a belief-kind
 * row as settled fact, because that is precisely the failure 16.E.18.1 exists
 * to prevent. Callers pass ONLY rows that already passed
 * `resolvePersistentMemoryAccess` — this function does not re-check, the
 * same division of labour `resolveSessionMemory` keeps between fetch/decide/
 * render.
 */
export function buildMemoryContextLine(rows: readonly PersistentMemoryRow[]): string {
  if (!rows.length) return "";
  const lines = rows.map((r) => {
    const tag = r.storeKind === "belief" ? "belief, not a confirmed fact" : "remembered context";
    const when = r.observedAt ? ` (as of ${r.observedAt})` : "";
    return `- [${tag}]${when} ${r.content}`;
  });
  return (
    `(Persistent memory on file about this — recorded previously, not from this conversation:\n` +
    `${lines.join("\n")}\n` +
    `A "belief" line is an inference and may be wrong or stale — treat it as background, verify before ` +
    `asserting it as settled, and never repeat it as though it came from a system of record. A "remembered ` +
    `context" line may also have changed since it was recorded.)`
  );
}

// ---------------------------------------------------------------------------
// The I/O half.
// ---------------------------------------------------------------------------

function rowFromDb(r: Record<string, unknown>): PersistentMemoryRow {
  return {
    id: r.id as string,
    storeKind: r.store_kind as MemoryStoreKind,
    entityKind: r.entity_kind as MemoryEntityKind,
    clientId: (r.client_id as string | null) ?? null,
    websiteId: (r.website_id as string | null) ?? null,
    subjectEmployeeId: (r.subject_employee_id as string | null) ?? null,
    content: r.content as string,
    sourceOrigin: r.source_origin as string,
    recordedByEmployeeId: (r.recorded_by_employee_id as string | null) ?? null,
    recordedByHint: (r.recorded_by_hint as string | null) ?? null,
    sourceTeachingCorrectionId: (r.source_teaching_correction_id as string | null) ?? null,
    sourceConversationId: (r.source_conversation_id as string | null) ?? null,
    observedAt: (r.observed_at as string | null) ?? null,
    recordedAt: r.recorded_at as string,
    active: r.active as boolean,
  };
}

export interface FindMemoryOptions {
  entityKind: MemoryEntityKind;
  clientId?: string | null;
  websiteId?: string | null;
  subjectEmployeeId?: string | null;
  /** Default true — a deactivated (superseded/corrected) memory is excluded
   *  unless a caller explicitly asks for the full history. */
  activeOnly?: boolean;
  /** Default 10 — a prompt-append block, not a report; keep it small. */
  limit?: number;
}

const SELECT_COLUMNS =
  "id, store_kind, entity_kind, client_id, website_id, subject_employee_id, content, source_origin, " +
  "recorded_by_employee_id, recorded_by_hint, source_teaching_correction_id, source_conversation_id, " +
  "observed_at, recorded_at, active";

/**
 * Fetch the stored rows for ONE entity. Never throws — a failure here must
 * not turn "no persistent memory" into a broken question, matching
 * `findCandidateSessionTurn`'s own contract exactly. Also degrades cleanly
 * if `persistent_memory` (migration 0151) is not yet applied to this
 * database — the same migrate-before-deploy window CLAUDE.md documents at
 * length — by treating a PGRST205/"schema cache" error as "nothing stored
 * yet" rather than a hard failure, since from a caller's point of view the
 * two are indistinguishable in effect (no memory to offer) even though only
 * one of them is actually a bug.
 */
export async function findPersistentMemory(
  supabase: SupabaseClient,
  opts: FindMemoryOptions
): Promise<PersistentMemoryRow[]> {
  try {
    let query = supabase.from("persistent_memory").select(SELECT_COLUMNS).eq("entity_kind", opts.entityKind);

    if (opts.entityKind === "client") {
      if (!opts.clientId) return [];
      query = query.eq("client_id", opts.clientId);
    } else if (opts.entityKind === "website") {
      if (!opts.websiteId) return [];
      query = query.eq("website_id", opts.websiteId);
    } else {
      if (!opts.subjectEmployeeId) return [];
      query = query.eq("subject_employee_id", opts.subjectEmployeeId);
    }

    if (opts.activeOnly !== false) query = query.eq("active", true);

    const { data, error } = await query.order("recorded_at", { ascending: false }).limit(opts.limit ?? 10);

    if (error) {
      if (error.code === "PGRST205" || /schema cache/i.test(error.message ?? "")) {
        // Migration 0151 not yet applied to this database. Not a bug in this
        // caller — see the migrate-before-deploy window CLAUDE.md documents.
        return [];
      }
      console.warn(`[persistent-memory] findPersistentMemory failed: ${error.message}`);
      return [];
    }
    return (data ?? []).map((r) => rowFromDb(r as unknown as Record<string, unknown>));
  } catch (err) {
    console.warn(`[persistent-memory] findPersistentMemory threw: ${String(err)}`);
    return [];
  }
}

/**
 * THE READY PRIMITIVE — fetch, then filter through the CURRENT asker's
 * CURRENT rights. Same composition shape as session-memory.ts's
 * `resolveSessionMemory`: a caller does not need to know the fetch and the
 * decision are two separate functions.
 */
export async function resolvePersistentMemory(
  supabase: SupabaseClient,
  opts: FindMemoryOptions & CurrentAsker
): Promise<PersistentMemoryRow[]> {
  const rows = await findPersistentMemory(supabase, opts);
  return rows.filter((r) => resolvePersistentMemoryAccess(r, opts));
}
