/**
 * THE HUMAN TEACHING INTERFACE — ROADMAP 16.E.9, migration 0141.
 *
 * The correction channel: a human says what should have happened and picks
 * where it belongs — memory · department_knowledge · company_policy ·
 * new_skill · test_case. Full grounding (the re-measured rating figures,
 * which of the five destinations have real infrastructure today and which do
 * not, the truth-origin decision, the department-resolution fallback) lives
 * in migration 0141's header — read that first, this file is the
 * implementation of what it decided.
 *
 * ── RAW NODE HAS TO BE ABLE TO LOAD THIS ────────────────────────────────────
 *
 * `evals/teaching.mjs` imports this `.ts` directly (Node 24 strips types on
 * import), the same discipline `truth-hierarchy.ts` and
 * `corpus-expectations.ts` already follow: no path aliases, `.ts` extensions
 * on relative imports, nothing type-stripping cannot erase. `sb` and `env`
 * arrive as parameters rather than being constructed here, so this module
 * cannot reach a database by itself and cannot be pointed at v1.
 *
 * ── THREE SMALL FUNCTIONS ARE DUPLICATED HERE ON PURPOSE ────────────────────
 *
 * `writeAudit`, `readPiiModeLocal` and `excerpt` already exist, respectively,
 * as `lib/audit.ts`'s `writeAuditLog`, `scripts/synthesis-write.mjs`'s
 * `readPiiMode`, and that same file's `excerpt`. None is imported. `lib/
 * audit.ts` imports `./supabase`, which pulls in Next.js-flavoured env
 * handling this module must not depend on — exactly the reason
 * `scripts/audit-log.mjs` is already a second, independent copy of it, with
 * its own header explaining why. `synthesis-write.mjs` lives in `scripts/`,
 * not `lib/`, and pulling a lib file's logic from a script would be the wrong
 * direction for the dependency to run. Three tiny, stable functions
 * duplicated with attribution is the same trade this repo already made twice;
 * a fourth copy of `writeAuditLog` specifically would not be safe to avoid —
 * it is the one CLAUDE.md names by name as belonging on every AI-initiated
 * write.
 *
 * ── ADDENDUM, 16.E.14, migration 0145 ────────────────────────────────────────
 *
 * `captureCorrection()` now also calls `./mistakes.ts`'s
 * `linkCorrectionToEpisode()` after the destination write, closing a gap
 * 16.E.14's own investigation found live: `episodes`' correction socket
 * (0140) was built for "whichever mechanism ships first," this file shipped
 * the very next migration, and nothing here ever wrote to it — grepped
 * before being fixed, zero references outside episodes.ts itself. See
 * migration 0145's header for the full investigation and why the fix is a
 * view plus this one call, not a third table.
 *
 * ── ADDENDUM, 16.E.18, migration 0151 ────────────────────────────────────────
 *
 * `queueMemory()` is gone. `writeMemory()` replaces it: `persistent_memory`
 * (0151) is the table `queueMemory()`'s own message said did not exist yet.
 * This is still the STORAGE half only, never inference — the entity a
 * memory is about is resolved STRUCTURALLY (an explicit hint the caller
 * supplied, or `ai_conversations.client_id` when the correction is anchored
 * to a conversation that already resolved one), never guessed from the free
 * text of `correction_text`. When neither source resolves an entity, the
 * correction is rejected with the reason named, the same shape
 * `writeDepartmentKnowledge` already uses when no department resolves. See
 * migration 0151's own header for why this is not the extraction/inference
 * engine 16.E.2/16.E.3 (both still gated) would eventually need to build.
 */

/* eslint-disable-next-line */
type Db = any;
type Env = Record<string, string | undefined>;

import { redactForWrite, MoneySurvivedError, type MoneyHit } from "./synthesis-redact.ts";
import { scanDocument, assertNoSecrets, piiMode, SecretSurvivedError, type PiiHit, type PiiMode } from "./pii-scan.ts";
import { linkCorrectionToEpisode } from "./mistakes.ts";
import { MEMORY_ENTITY_KINDS, type MemoryEntityKind, type MemoryStoreKind } from "./persistent-memory.ts";

export const DESTINATIONS = ["memory", "department_knowledge", "company_policy", "new_skill", "test_case"] as const;
export type Destination = (typeof DESTINATIONS)[number];

/**
 * Only consulted when `destination === "memory"`. Every field is a
 * caller-supplied HINT, never inferred from `correctionText` — see
 * `pickMemoryEntity` below and this file's 16.E.18 addendum above.
 */
export interface MemoryEntityHint {
  entityKind?: MemoryEntityKind | null;
  clientId?: string | null;
  websiteId?: string | null;
  subjectEmployeeId?: string | null;
  /** Defaults to 'memory' (contextual) when omitted — see pickMemoryEntity. */
  storeKind?: MemoryStoreKind | null;
}

export interface CorrectionInput {
  destination: Destination;
  correctionText: string;
  conversationId?: string | null;
  /** Explicit override; looked up from conversationId when omitted. */
  originalQuestion?: string | null;
  originalAnswer?: string | null;
  correctedByEmployeeId?: string | null;
  correctedByHint?: string | null;
  channelKey?: string | null;
  /** Only read when destination === "memory". */
  memoryEntity?: MemoryEntityHint | null;
}

export interface DestinationResult {
  status: "written" | "rejected" | "queued";
  resultTable?: string | null;
  resultId?: string | null;
  resultDetail: Record<string, unknown>;
}

interface AuditEntry {
  actorType: "ai" | "employee" | "system" | "n8n_workflow";
  actorId?: string | null;
  entityTable: string;
  entityId?: string | null;
  action: "create" | "update" | "delete";
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
}

/** See the file header — a deliberate third copy, not an oversight. */
async function writeAudit(sb: Db, entry: AuditEntry): Promise<void> {
  const { error } = await sb.from("audit_logs").insert({
    actor_type: entry.actorType,
    actor_id: entry.actorId ?? null,
    entity_table: entry.entityTable,
    entity_id: entry.entityId ?? null,
    action: entry.action,
    before: entry.before ?? null,
    after: entry.after ?? null,
    metadata: entry.metadata ?? null,
  });
  if (error) console.error("[teaching] failed to write audit log", error, entry);
}

/** Trim without cutting mid-word where avoidable. Same shape as synthesis-write.mjs's excerpt. */
function excerpt(text: string, max: number): string {
  const s = String(text ?? "").trim();
  if (s.length <= max) return s || "(empty)";
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut}…`;
}

/**
 * Fold a question to its comparison key — byte-for-byte the same rule
 * `scripts/corpus-measure.mjs`'s `normaliseQuestion` applies, duplicated
 * rather than imported because that file lives in `scripts/`, not `lib/`,
 * and a lib module reaching into scripts/ for a five-line pure function is
 * the wrong direction for this codebase's layering (the opposite case from
 * `v2Client` and `selectAll`, which stay CLI-only and are never imported by
 * anything the live app loads). Correctness matters here specifically:
 * disagreeing with `corpus-seed.mjs` on this fold would create a duplicate
 * `corpus_questions` row for what should be the same question.
 */
function normaliseQuestion(q: string): string {
  return String(q ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[?.!。？！]+$/u, "");
}

/**
 * Read BRAIN_PII_SCAN the same way `synthesis-write.mjs`'s `readPiiMode`
 * does: settings row is the authority, env var is the floor, `enforce` is
 * the code default. See that file's header for why a missing row is fine and
 * a failing query is not.
 */
async function readPiiModeLocal(sb: Db, env: Env): Promise<PiiMode> {
  let modeRaw: string | null | undefined = env.BRAIN_PII_SCAN ?? null;
  const { data, error } = await sb.from("settings").select("value").eq("key", "BRAIN_PII_SCAN").maybeSingle();
  if (error && error.code !== "PGRST116") throw new Error(`read BRAIN_PII_SCAN: ${error.message}`);
  if (data?.value != null) modeRaw = data.value;
  return piiMode(modeRaw);
}

// ─────────────────────────────────────────────────────────────────────────
// Department resolution — the correcting employee's own, falling back only
// when exactly one department exists to fall back to. See 0141's header.
// ─────────────────────────────────────────────────────────────────────────

export interface DepartmentResolution {
  departmentKey: string | null;
  resolution: "resolved_from_employee" | "ambiguous_employee_departments" | "fallback_only_department_exists" | "no_department_resolvable";
  candidates?: string[];
}

export async function resolveCorrectorDepartment(sb: Db, employeeId: string | null | undefined): Promise<DepartmentResolution> {
  if (employeeId) {
    const { data, error } = await sb.from("employee_departments").select("department_key").eq("employee_id", employeeId);
    if (error) throw new Error(`employee_departments: ${error.message}`);
    const keys = [...new Set<string>((data ?? []).map((r: { department_key: string }) => r.department_key))];
    if (keys.length === 1) return { departmentKey: keys[0], resolution: "resolved_from_employee" };
    if (keys.length > 1) return { departmentKey: null, resolution: "ambiguous_employee_departments", candidates: keys };
  }

  // No employee, or the employee belongs to none. Fall back ONLY when there
  // is exactly one department to fall back to — refuse to guess the moment
  // that stops being true, the same call `connections.scope` makes by having
  // no default at all.
  const { data: active, error: activeErr } = await sb.from("departments").select("key").eq("status", "active");
  if (activeErr) throw new Error(`departments: ${activeErr.message}`);
  const keys = (active ?? []).map((d: { key: string }) => d.key);
  if (keys.length === 1) return { departmentKey: keys[0], resolution: "fallback_only_department_exists" };
  return { departmentKey: null, resolution: "no_department_resolvable", candidates: keys };
}

// ─────────────────────────────────────────────────────────────────────────
// department_knowledge — REAL, wired end to end.
// ─────────────────────────────────────────────────────────────────────────

const HUMAN_CORRECTION_BANNER =
  "**HUMAN CORRECTION — recorded directly by a Verz staff member correcting an answer, not agent-inferred. Truth " +
  "rank 1 (`system_of_record`, origin `console_observation`) — a first-hand human observation outranks agent-" +
  "derived knowledge (rank 4, `agent_synthesis`) and is outranked only by another system of record for the same " +
  "fact.**\n\n";

interface CorrectionRow {
  id: string;
  conversation_id: string | null;
  original_question: string | null;
  original_answer: string | null;
  correction_text: string;
  destination: Destination;
  corrected_by_employee_id: string | null;
  corrected_by_hint: string | null;
  corrected_at: string;
}

function correctorLabel(c: CorrectionRow): string {
  if (c.corrected_by_employee_id) return "By a Verz staff member";
  if (c.corrected_by_hint) return `By ${c.corrected_by_hint}`;
  return "By an unidentified caller";
}

export async function writeDepartmentKnowledge(sb: Db, env: Env, correction: CorrectionRow): Promise<DestinationResult> {
  const deptResolution = await resolveCorrectorDepartment(sb, correction.corrected_by_employee_id);
  if (!deptResolution.departmentKey) {
    return {
      status: "rejected",
      resultDetail: {
        reason:
          `No department could be resolved (${deptResolution.resolution}). An unowned, unpublished ` +
          `knowledge_documents row would be invisible to everyone under department_row_visible()'s fail-closed ` +
          `default, so this is refused rather than written where nobody could ever see it.`,
        department_resolution: deptResolution.resolution,
        candidates: deptResolution.candidates ?? null,
      },
    };
  }

  const titleSeed = correction.original_question || correction.correction_text;
  const title = `Correction: ${excerpt(titleSeed, 90)}`;

  const lines: string[] = ["## What should have happened", correction.correction_text];
  if (correction.original_question || correction.original_answer) {
    lines.push("", "## Context — the original question and the answer this corrects");
    if (correction.original_question) lines.push("", "### Asked", correction.original_question);
    if (correction.original_answer) lines.push("", "### Answered (this was wrong)", excerpt(correction.original_answer, 1500));
  }
  lines.push("", "## Recorded", `${correctorLabel(correction)}, ${correction.corrected_at}. teaching_corrections ${correction.id}.`);

  let redacted;
  try {
    redacted = redactForWrite({ title, content: `${HUMAN_CORRECTION_BANNER}${lines.join("\n")}` });
  } catch (e) {
    if (e instanceof MoneySurvivedError) {
      return {
        status: "rejected",
        resultDetail: { reason: "money_survived_redaction", rules: e.hits.map((h: MoneyHit) => h.rule) },
      };
    }
    throw e;
  }

  const mode = await readPiiModeLocal(sb, env);
  const scan = scanDocument({ title: redacted.entry.title, content: redacted.entry.content }, mode);
  if (mode === "enforce") {
    try {
      assertNoSecrets(scan);
    } catch (e) {
      if (e instanceof SecretSurvivedError) {
        return { status: "rejected", resultDetail: { reason: "secret_survived_scan", rules: e.hits.map((h: PiiHit) => h.rule) } };
      }
      throw e;
    }
  }

  const row = {
    doc_type: "correction",
    title: scan.title,
    source: "human_correction",
    source_url: `teaching://correction/${correction.id}`,
    content: scan.content,
    tags: ["human-correction", "destination:department_knowledge"],
    department_key: deptResolution.departmentKey,
    shared_at: null,
    shared_by: null,
    pii_verdict: mode === "off" ? null : scan.verdict,
    pii_scanned_at: mode === "off" ? null : new Date().toISOString(),
  };

  const { data: written, error } = await sb.from("knowledge_documents").upsert(row, { onConflict: "source,source_url" }).select("id").single();
  if (error) throw new Error(`upsert knowledge_documents: ${error.message}`);

  await writeAudit(sb, {
    actorType: correction.corrected_by_employee_id ? "employee" : "system",
    actorId: correction.corrected_by_employee_id ?? correction.corrected_by_hint ?? "unknown",
    entityTable: "knowledge_documents",
    entityId: written.id,
    action: "create",
    before: null,
    after: { title: row.title, department_key: row.department_key, doc_type: row.doc_type },
    metadata: {
      roadmap: "16.E.9",
      teaching_correction_id: correction.id,
      money_removed: redacted.removed.length,
      pii_verdict: scan.verdict,
    },
  });

  return {
    status: "written",
    resultTable: "knowledge_documents",
    resultId: written.id,
    resultDetail: {
      department_key: deptResolution.departmentKey,
      department_resolution: deptResolution.resolution,
      money_removed: redacted.removed.length,
      pii_verdict: scan.verdict,
      pii_mode: mode,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// test_case — REAL, wired narrowly: a corpus_questions row, never an
// auto-derived corpus_expectations assertion. See 0141's header.
// ─────────────────────────────────────────────────────────────────────────

export async function writeTestCase(
  sb: Db,
  correction: CorrectionRow,
  conversationSource: string | null,
  conversationCreatedAt: string | null
): Promise<DestinationResult> {
  const question = (correction.original_question || "").trim();
  if (!question) {
    return {
      status: "rejected",
      resultDetail: {
        reason:
          "No resolvable question text -- a corpus item needs a question, and none was available (no " +
          "conversationId given, the conversation could not be found, or it carried no question text).",
      },
    };
  }

  const questionKey = normaliseQuestion(question);
  const provenance =
    conversationSource === "human"
      ? "human_ask"
      : conversationSource === "machine"
        ? "machine_ask"
        : conversationSource === "eval"
          ? "eval_ask"
          : "authored";

  const { data: existing, error: existingErr } = await sb
    .from("corpus_questions")
    .select("id, tags")
    .eq("question_key", questionKey)
    .maybeSingle();
  if (existingErr) throw new Error(`corpus_questions ${questionKey}: ${existingErr.message}`);

  if (existing) {
    const tags = [...new Set([...(existing.tags ?? []), "human-corrected"])];
    const { data: updated, error: updErr } = await sb
      .from("corpus_questions")
      .update({ tags, updated_at: new Date().toISOString() })
      .eq("id", existing.id)
      .select("id")
      .single();
    if (updErr) throw new Error(`update corpus_questions ${existing.id}: ${updErr.message}`);
    return {
      status: "written",
      resultTable: "corpus_questions",
      resultId: updated.id,
      resultDetail: { created: false, question_key: questionKey, note: "row already existed; tagged human-corrected, its status and expectations were left untouched" },
    };
  }

  const askedAt = conversationCreatedAt ?? correction.corrected_at ?? new Date().toISOString();
  const { data: inserted, error: insErr } = await sb
    .from("corpus_questions")
    .insert({
      question_key: questionKey,
      question,
      provenance,
      ask_count: 1,
      human_ask_count: provenance === "human_ask" ? 1 : 0,
      first_asked_at: askedAt,
      last_asked_at: askedAt,
      example_conversation_id: correction.conversation_id ?? null,
      status: "ungraded",
      tags: ["human-corrected"],
      note: `Surfaced via a human correction (teaching_corrections ${correction.id}). Not auto-graded — see migration 0141's header on why a machine-derived assertion from free text is not written automatically.`,
    })
    .select("id")
    .single();
  if (insErr) throw new Error(`insert corpus_questions: ${insErr.message}`);

  await writeAudit(sb, {
    actorType: correction.corrected_by_employee_id ? "employee" : "system",
    actorId: correction.corrected_by_employee_id ?? correction.corrected_by_hint ?? "unknown",
    entityTable: "corpus_questions",
    entityId: inserted.id,
    action: "create",
    before: null,
    after: { question_key: questionKey, provenance, status: "ungraded" },
    metadata: { roadmap: "16.E.9", teaching_correction_id: correction.id },
  });

  return {
    status: "written",
    resultTable: "corpus_questions",
    resultId: inserted.id,
    resultDetail: { created: true, question_key: questionKey, provenance },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// memory — REAL as of 16.E.18 / migration 0151. Storage only: the entity is
// resolved STRUCTURALLY, never guessed from correctionText. See this file's
// 16.E.18 addendum above and migration 0151's own header.
// ─────────────────────────────────────────────────────────────────────────

export interface MemoryEntityResolution {
  entityKind: MemoryEntityKind;
  clientId: string | null;
  websiteId: string | null;
  subjectEmployeeId: string | null;
  storeKind: MemoryStoreKind;
  /** For the audit trail / result_detail — never used to change the
   *  decision, only to explain it. */
  resolution: "explicit_hint" | "conversation_client_id";
}

/**
 * Pure. Decide which entity a memory is about, from ONLY two structural
 * sources — never from parsing `correctionText`. Exported so
 * `evals/persistent-memory.mjs` can prove every branch without a database.
 *
 *   1. An explicit hint the caller supplied (the admin console, or a future
 *      caller that already knows which client/website/employee this is
 *      about — e.g. the console screen this correction was raised from).
 *      Trusted as given; this function does not re-validate that the id
 *      exists (the real FK in migration 0151 does that, and refuses the
 *      insert if it does not).
 *   2. `conversationClientId` — `ai_conversations.client_id` for the
 *      conversation this correction is anchored to, when the caller
 *      resolved one already and no explicit hint overrides it. A REAL,
 *      already-stored fact (16.E.10.1 already measured it: populated on a
 *      minority of rows, but never inferred — either the caller already put
 *      it there, or it is absent), never text-mined from the correction.
 *
 * Returns null when neither source resolves an entity — the caller must
 * reject, not guess, the same instinct `writeDepartmentKnowledge` already
 * applies when no department resolves.
 */
export function pickMemoryEntity(
  hint: MemoryEntityHint | null | undefined,
  conversationClientId: string | null | undefined
): MemoryEntityResolution | null {
  const storeKind: MemoryStoreKind = hint?.storeKind === "belief" ? "belief" : "memory";

  if (hint?.entityKind && MEMORY_ENTITY_KINDS.includes(hint.entityKind)) {
    if (hint.entityKind === "client" && hint.clientId) {
      return { entityKind: "client", clientId: hint.clientId, websiteId: null, subjectEmployeeId: null, storeKind, resolution: "explicit_hint" };
    }
    if (hint.entityKind === "website" && hint.websiteId) {
      return { entityKind: "website", clientId: null, websiteId: hint.websiteId, subjectEmployeeId: null, storeKind, resolution: "explicit_hint" };
    }
    if (hint.entityKind === "employee" && hint.subjectEmployeeId) {
      return { entityKind: "employee", clientId: null, websiteId: null, subjectEmployeeId: hint.subjectEmployeeId, storeKind, resolution: "explicit_hint" };
    }
    // entityKind named but its matching id was not supplied — falls through
    // to the conversation fallback rather than being treated as resolved.
  }

  if (conversationClientId) {
    return { entityKind: "client", clientId: conversationClientId, websiteId: null, subjectEmployeeId: null, storeKind, resolution: "conversation_client_id" };
  }

  return null;
}

export async function writeMemory(
  sb: Db,
  env: Env,
  correction: CorrectionRow,
  hint: MemoryEntityHint | null | undefined
): Promise<DestinationResult> {
  let conversationClientId: string | null = null;
  if (correction.conversation_id && !(hint?.entityKind)) {
    const { data, error } = await sb.from("ai_conversations").select("client_id").eq("id", correction.conversation_id).maybeSingle();
    if (error) throw new Error(`ai_conversations ${correction.conversation_id}: ${error.message}`);
    conversationClientId = data?.client_id ?? null;
  }

  const resolved = pickMemoryEntity(hint, conversationClientId);
  if (!resolved) {
    return {
      status: "rejected",
      resultDetail: {
        reason:
          "No entity could be resolved structurally. A persistent memory must be anchored to a client, " +
          "website or employee -- supply memoryEntity explicitly, or correct a conversation whose " +
          "ai_conversations.client_id is already populated. Never guessed from correctionText.",
      },
    };
  }

  // SAME redact -> scan pipeline writeDepartmentKnowledge uses, not a third
  // copy of it (house rule, CLAUDE.md). A stored memory is read back and can
  // reach the model via buildMemoryContextLine() (lib/brain/persistent-
  // memory.ts) exactly the way a knowledge_documents entry reaches it via
  // knowledge_search -- the same leak shape, the same fix. "title" here is
  // synthetic (persistent_memory has no title column) and used only to give
  // scanDocument something to scan alongside the content; never stored.
  const syntheticTitle = `Persistent memory: ${resolved.entityKind}`;
  let redacted;
  try {
    redacted = redactForWrite({ title: syntheticTitle, content: correction.correction_text });
  } catch (e) {
    if (e instanceof MoneySurvivedError) {
      return { status: "rejected", resultDetail: { reason: "money_survived_redaction", rules: e.hits.map((h: MoneyHit) => h.rule) } };
    }
    throw e;
  }

  const mode = await readPiiModeLocal(sb, env);
  const scan = scanDocument({ title: syntheticTitle, content: redacted.entry.content }, mode);
  if (mode === "enforce") {
    try {
      assertNoSecrets(scan);
    } catch (e) {
      if (e instanceof SecretSurvivedError) {
        return { status: "rejected", resultDetail: { reason: "secret_survived_scan", rules: e.hits.map((h: PiiHit) => h.rule) } };
      }
      throw e;
    }
  }

  const { data: inserted, error } = await sb
    .from("persistent_memory")
    .insert({
      store_kind: resolved.storeKind,
      entity_kind: resolved.entityKind,
      client_id: resolved.clientId,
      website_id: resolved.websiteId,
      subject_employee_id: resolved.subjectEmployeeId,
      content: scan.content,
      source_origin: "console_observation",
      recorded_by_employee_id: correction.corrected_by_employee_id,
      recorded_by_hint: correction.corrected_by_hint,
      source_teaching_correction_id: correction.id,
      source_conversation_id: correction.conversation_id,
    })
    .select("id")
    .single();

  if (error) {
    // Migration 0151 not yet applied to this database -- the exact
    // migrate-before-deploy window CLAUDE.md documents at length, pointed at
    // a table instead of a function. Queued, honestly, rather than a 400
    // that reads like this code is broken.
    if (error.code === "PGRST205" || /schema cache/i.test(error.message ?? "")) {
      return {
        status: "queued",
        resultTable: null,
        resultId: null,
        resultDetail: {
          reason: "persistent_memory (migration 0151) is not yet applied to this database. Captured; replay once the migration lands.",
          // Proves the ORDER even while the table is missing: redaction and
          // the secret scan already ran, ABOVE this branch, before the insert
          // was even attempted -- a money figure or credential is caught
          // whether or not persistent_memory exists yet.
          would_have_written: {
            store_kind: resolved.storeKind,
            entity_kind: resolved.entityKind,
            resolution: resolved.resolution,
            money_removed: redacted.removed.length,
            pii_verdict: scan.verdict,
          },
        },
      };
    }
    throw new Error(`insert persistent_memory: ${error.message}`);
  }

  await writeAudit(sb, {
    actorType: correction.corrected_by_employee_id ? "employee" : "system",
    actorId: correction.corrected_by_employee_id ?? correction.corrected_by_hint ?? "unknown",
    entityTable: "persistent_memory",
    entityId: inserted.id,
    action: "create",
    before: null,
    after: { store_kind: resolved.storeKind, entity_kind: resolved.entityKind },
    metadata: {
      roadmap: "16.E.18",
      teaching_correction_id: correction.id,
      entity_resolution: resolved.resolution,
      money_removed: redacted.removed.length,
      pii_verdict: scan.verdict,
    },
  });

  return {
    status: "written",
    resultTable: "persistent_memory",
    resultId: inserted.id,
    resultDetail: {
      store_kind: resolved.storeKind,
      entity_kind: resolved.entityKind,
      entity_resolution: resolved.resolution,
      money_removed: redacted.removed.length,
      pii_verdict: scan.verdict,
      pii_mode: mode,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// new_skill / company_policy — honestly queued. No table to write to
// (new_skill), or a table that exists but does not fit the shape of a
// free-text correction (company_policy). See 0141's header for the live
// measurement each of these cites.
// ─────────────────────────────────────────────────────────────────────────

export function queueNewSkill(): DestinationResult {
  return {
    status: "queued",
    resultTable: null,
    resultId: null,
    resultDetail: {
      reason:
        "No skill/procedure table exists. 16.E.15 (procedure store) is explicitly gated — 'needs repeated " +
        "episodes' — and unbuilt, confirmed live by scripts/teaching-measure.mjs (skills / procedures / " +
        "procedure_store all absent). Queued until it lands.",
    },
  };
}

export function queueCompanyPolicy(): DestinationResult {
  return {
    status: "queued",
    resultTable: null,
    resultId: null,
    resultDetail: {
      reason:
        "`policies` (migration 0133) exists but its shape does not fit a free-text correction: scope is only " +
        "'tool_call' and condition_type only 'tool_not_in_allowed_set', confirmed live. Writing a correction " +
        "into that table would silently not do what the table's own contract claims. Flagged for a human to " +
        "formalize as an explicit policy, never force-fit.",
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────
// The one entry point.
// ─────────────────────────────────────────────────────────────────────────

export interface CaptureResult {
  correction: CorrectionRow & { status: string; result_table: string | null; result_id: string | null; result_detail: Record<string, unknown> };
  destinationResult: DestinationResult;
}

/**
 * Capture a correction and attempt to act on it, synchronously, in one call.
 *
 * The row is inserted at status='queued' FIRST, before any destination
 * handler runs — so a crash mid-write leaves a truthfully 'queued' row
 * rather than nothing at all, the same directional choice 16.B.23 (the
 * migrate-before-deploy window) already made: a slightly-behind status beats
 * a lost row. There is no retry queue for a failed real-time attempt in this
 * wave — the caller gets a definitive written/rejected/queued result back
 * from this one call, which is enough for a synchronous UI action; a
 * background reprocessing pass for a destination that briefly errored is a
 * reasonable follow-up, not built here.
 */
/**
 * ── 16.F.39 — CAPTURE A CORRECTION WITHOUT ACTING ON IT ────────────────────
 *
 * Rupash, 2026-08-31: *"build learning loop so that it can self learn and
 * improve."*
 *
 * `captureCorrection` above APPLIES immediately — `destination: "memory"`
 * runs `writeMemory` and the fact is live. That is right for the console,
 * where a person chose the destination and pressed the button. It is exactly
 * wrong for text typed into a chat.
 *
 * **An automatic write from chat into the corpus MIRA answers from is how one
 * annoyed message becomes a permanent false fact** — and `persistent_memory`
 * is injected into future answers (proven live by `eval:memory-wiring-live`),
 * so a wrong entry does not sit inertly in a table, it argues with the
 * records in every later answer. The gate is the design, not caution added
 * afterwards.
 *
 * NO NEW STATUS AND NO MIGRATION. 0141 already defines
 * `status in ('queued','written','rejected')` defaulting to `'queued'`, with
 * `check (status = 'queued' or processed_at is not null)` — so a row that has
 * been captured and not yet acted on is ALREADY expressible, and inventing a
 * `'proposed'` state beside it would be a second spelling of one idea.
 *
 * The destination is recorded as the PROPOSAL, not as a decision: nothing
 * runs until somebody applies it.
 */
export async function proposeCorrection(
  sb: Db,
  input: CorrectionInput
): Promise<{ id: string; status: string } | null> {
  const correctionText = String(input.correctionText ?? "").trim();
  if (!correctionText) return null;
  if (!DESTINATIONS.includes(input.destination)) return null;

  let originalQuestion = input.originalQuestion ?? null;
  let originalAnswer = input.originalAnswer ?? null;
  if (input.conversationId && (originalQuestion === null || originalAnswer === null)) {
    const { data, error } = await sb
      .from("ai_conversations")
      .select("question, answer")
      .eq("id", input.conversationId)
      .maybeSingle();
    // Destructured and checked — a bad column here would look like a
    // conversation with no question, and the proposal would be captured with
    // nothing for a reviewer to judge it against.
    if (error) {
      console.warn(`[teaching] propose: could not read conversation: ${error.message}`);
      return null;
    }
    if (data) {
      originalQuestion ??= data.question ?? null;
      originalAnswer ??= data.answer ?? null;
    }
  }

  const { data: inserted, error } = await sb
    .from("teaching_corrections")
    .insert({
      conversation_id: input.conversationId ?? null,
      original_question: originalQuestion,
      original_answer: originalAnswer,
      correction_text: correctionText,
      destination: input.destination,
      corrected_by_employee_id: input.correctedByEmployeeId ?? null,
      corrected_by_hint: input.correctedByHint ?? null,
      channel_key: input.channelKey ?? null,
    })
    .select("id, status")
    .single();
  if (error) {
    // NEVER THROWS TO THE CALLER. This runs beside a real answer in the Lark
    // path; a failure to capture a proposal must not cost somebody their
    // reply. The same contract `resolveSessionMemory` keeps.
    console.warn(`[teaching] propose: insert failed: ${error.message}`);
    return null;
  }

  await writeAudit(sb, {
    actorType: input.correctedByEmployeeId ? "employee" : "system",
    actorId: input.correctedByEmployeeId ?? input.correctedByHint ?? "unknown",
    entityTable: "teaching_corrections",
    entityId: inserted.id,
    action: "create",
    before: null,
    after: { destination: input.destination, proposed: true },
    metadata: { roadmap: "16.F.39", applied: false },
  }).catch(() => {
    /* an audit failure must not lose the proposal itself */
  });

  return { id: inserted.id as string, status: inserted.status as string };
}

export async function captureCorrection(sb: Db, env: Env, input: CorrectionInput): Promise<CaptureResult> {
  const correctionText = String(input.correctionText ?? "").trim();
  if (!correctionText) throw new Error("correctionText is required");
  if (!DESTINATIONS.includes(input.destination)) {
    throw new Error(`destination must be one of ${DESTINATIONS.join(", ")}, got ${JSON.stringify(input.destination)}`);
  }

  let originalQuestion = input.originalQuestion ?? null;
  let originalAnswer = input.originalAnswer ?? null;
  let conversationSource: string | null = null;
  let conversationCreatedAt: string | null = null;

  if (input.conversationId && (originalQuestion === null || originalAnswer === null)) {
    const { data, error } = await sb
      .from("ai_conversations")
      .select("question, answer, source, created_at")
      .eq("id", input.conversationId)
      .maybeSingle();
    if (error) throw new Error(`ai_conversations ${input.conversationId}: ${error.message}`);
    if (data) {
      if (originalQuestion === null) originalQuestion = data.question ?? null;
      if (originalAnswer === null) originalAnswer = data.answer ?? null;
      conversationSource = data.source ?? null;
      conversationCreatedAt = data.created_at ?? null;
    }
  }

  const { data: inserted, error: insertErr } = await sb
    .from("teaching_corrections")
    .insert({
      conversation_id: input.conversationId ?? null,
      original_question: originalQuestion,
      original_answer: originalAnswer,
      correction_text: correctionText,
      destination: input.destination,
      corrected_by_employee_id: input.correctedByEmployeeId ?? null,
      corrected_by_hint: input.correctedByHint ?? null,
      channel_key: input.channelKey ?? null,
    })
    .select("*")
    .single();
  if (insertErr) throw new Error(`insert teaching_corrections: ${insertErr.message}`);

  await writeAudit(sb, {
    actorType: input.correctedByEmployeeId ? "employee" : "system",
    actorId: input.correctedByEmployeeId ?? input.correctedByHint ?? "unknown",
    entityTable: "teaching_corrections",
    entityId: inserted.id,
    action: "create",
    before: null,
    after: { destination: inserted.destination, has_conversation: Boolean(inserted.conversation_id) },
    metadata: { roadmap: "16.E.9" },
  });

  let result: DestinationResult;
  if (input.destination === "department_knowledge") {
    result = await writeDepartmentKnowledge(sb, env, inserted);
  } else if (input.destination === "test_case") {
    result = await writeTestCase(sb, inserted, conversationSource, conversationCreatedAt);
  } else if (input.destination === "memory") {
    result = await writeMemory(sb, env, inserted, input.memoryEntity ?? null);
  } else if (input.destination === "new_skill") {
    result = queueNewSkill();
  } else {
    result = queueCompanyPolicy();
  }

  const { data: updated, error: updateErr } = await sb
    .from("teaching_corrections")
    .update({
      status: result.status,
      result_table: result.resultTable ?? null,
      result_id: result.resultId ?? null,
      result_detail: result.resultDetail ?? {},
      processed_at: new Date().toISOString(),
    })
    .eq("id", inserted.id)
    .select("*")
    .single();
  if (updateErr) throw new Error(`update teaching_corrections ${inserted.id}: ${updateErr.message}`);

  // ROADMAP 16.E.14. Close the loop 0140 built and left open: `episodes`'
  // correction socket exists for "whichever mechanism ships first", and this
  // IS that mechanism, but nothing wrote to it until now (confirmed live by
  // grep before this line was added — zero references to correction_source
  // outside episodes.ts/episodes-report.mjs/evals/episodes.mjs). Wired HERE,
  // inside captureCorrection() itself, rather than in its one caller today
  // (`app/api/admin/teaching/route.ts`) so every future caller of the
  // correction channel gets it automatically. Best-effort: a failure to link
  // must never fail the correction capture that already succeeded above.
  if (updated.conversation_id) {
    const link = await linkCorrectionToEpisode(sb, {
      conversationId: updated.conversation_id,
      correctionId: updated.id,
      correctedAt: updated.corrected_at,
    });
    if (!link.linked) console.log(`[teaching] episode link not made for correction ${updated.id}: ${link.reason}`);
  }

  return { correction: updated, destinationResult: result };
}
