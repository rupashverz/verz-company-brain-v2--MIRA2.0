#!/usr/bin/env node
/**
 * WRITE ONE SYNTHESIZED KNOWLEDGE DOCUMENT FROM ONE APPROVED CANDIDATE —
 * ROADMAP 16.E.6 (the writer) and 16.E.7 (audience scoping), which the roadmap
 * says ship together: "16.E.6 IS the ingest §15's deferred list means."
 *
 * `synthesis-seed.mjs` writes a CANDIDATE — a recurring ticket shape, still
 * nobody's opinion about whether it is worth knowing. This script is the other
 * half: it takes ONE candidate a human has approved at /admin/synthesis
 * (`npm run synthesis:decide`), fetches its sampled Freshdesk bodies, and
 * writes a `knowledge_documents` row from them.
 *
 *   npm run synthesis:write -- --shape "<shape key or unique substring>"
 *   npm run synthesis:write -- --shape "..." --dry-run
 *   npm run synthesis:write -- --shape "..." --run-id <uuid>
 *   npm run synthesis:write -- --all-approved
 *   npm run synthesis:write -- --shape "..." --draft-file draft.json --dry-run
 *
 * ── THE GATE, AND WHY IT IS CHECKED HERE AND NOT TRUSTED FROM THE CALLER ────
 *
 * 0124's own header: "approval gates the Freshdesk fetch, not the other way
 * round." `synthesizeCandidate()` below refuses any candidate whose
 * `status !== 'approved'` BEFORE the first Freshdesk call, not after — the
 * expensive half of this item is the fetch, and the whole point of the
 * candidate table is that a human's approval is what may spend it.
 *
 * ── REDACT BEFORE WRITE, IN THE ORDER THE ITEM NAMES ─────────────────────────
 *
 * Two passes, money first: `redactForWrite()` (lib/brain/synthesis-redact.ts)
 * throws `MoneySurvivedError` if a commercial figure is still in the entry
 * after redaction — proven on a real money-bearing ticket by
 * `evals/synthesis-redaction.mjs`, which this writer does not re-implement,
 * only calls. Then `scanDocument()`/`assertNoSecrets()`
 * (lib/brain/pii-scan.ts, 16.B.2) run the SAME scan `sync-lark-wiki.mjs`
 * already runs on Lark SOPs — a ticket can just as easily carry a pasted
 * password or an NRIC as a wiki page can, and this repo already has one
 * scanner for that; writing a second would be the exact duplication CLAUDE.md
 * keeps finding.
 *
 * ── AUDIENCE SCOPING (16.E.7): COMPOSE WITH 0123/0126, DO NOT REBUILD THEM ──
 *
 * Every row this writer produces carries `source = 'ticket_synthesis'` and
 * `department_key = 'maintenance'` — the department that owns Freshdesk's
 * corpus, per migration 0139, which registers `ticket_synthesis` as a
 * `connections` row the same way 0117 registered `lark_wiki`. Once 0139 is
 * applied, `knowledge_department_from_source()` (0123) FORCES that ownership
 * on every insert; until then this script sets it explicitly and the trigger
 * no-ops for an unrecognised source, so the value lands correctly either way
 * — see 0139's own header for why that degrade-gracefully property is real
 * and not assumed.
 *
 * `shared_at` IS NEVER SET HERE. Approving a candidate authorises a fetch; it
 * says nothing about prose nobody has read. Unpublished + department-owned
 * means visible only to Maintenance's members via `department_row_visible()`
 * (0126) — and, measured against 0126's own "what this does not do", not even
 * reachable through MIRA today, because none of `search_knowledge()`'s three
 * callers pass an employee id yet. Publishing company-wide is a human act on
 * /admin/knowledge (16.F.3), not this writer's.
 *
 * ── TRUTH RANK: REUSED, NOT INVENTED ─────────────────────────────────────────
 *
 * `truth_origins.agent_synthesis` (migration 0125) already exists, at tier
 * `agent_knowledge` (rank 4), and its own description already reads
 * "ticket_synthesis and synthesis_candidates" — written before this script
 * existed, for exactly this. The banner this writer prepends to every document
 * says so in the text itself, because `knowledge_documents` has no per-row
 * origin column and `search_knowledge()` returns `content` whole to anyone who
 * can reach it (16.B.2's own boundary statement) — the same reason the
 * superseded-SLA warning in `sync-lark-wiki.mjs` is IN the body, not beside it.
 *
 * ── WHAT A "SYNTHESIS" IS HERE, STATED HONESTLY ─────────────────────────────
 *
 * The default draft (`buildSynthesisDraft`) is a MECHANICAL aggregation: the
 * cluster's own numbers, plus the real sampled ticket bodies, redacted and
 * excerpted. It is not a model-written procedure — building an LLM-authoring
 * step belongs with `lib/brain/llm/`'s existing provider/routing/cost
 * machinery, which this item does not touch, and a second, parallel way of
 * calling a model would be exactly the kind of duplication this codebase keeps
 * finding and regretting. `--draft-file` is the extension point: pass a
 * `{"title": "...", "content": "..."}` JSON file and this script skips the
 * Freshdesk fetch entirely and runs everything downstream of it — the safety
 * pipeline (gate, redact, scope, write, audit) is the reusable part regardless
 * of who or what wrote the prose.
 *
 * ── IDEMPOTENCY, THE SAME KEY THE WIKI SYNC USES ────────────────────────────
 *
 * `(source, source_url)` has been a partial unique index since 0052.
 * `source_url` here is `synthesis://candidate/<candidate id>` — stable across
 * re-runs of the SAME candidate, so re-synthesizing (`--force`) UPDATES the
 * existing row rather than duplicating it, the same property that keeps
 * `sync-lark-wiki.mjs` idempotent on a re-run.
 *
 * ── RATE LIMIT ───────────────────────────────────────────────────────────────
 *
 * 0124's header: the tenant reports 40 requests/minute on this endpoint,
 * measured via the `X-RateLimit-*` headers `synthesis-fetch.mjs` prints. The
 * throttle here is GLOBAL to the process (a module-level last-fetch clock),
 * not per-candidate, so `--all-approved` paces itself across candidate
 * boundaries too rather than only within one.
 *
 * RAW-NODE LOADABLE, same discipline as every other script here: `.ts`
 * extensions on relative imports, no path aliases.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { v2Client, loadEnvLocal } from "./corpus-measure.mjs";
import { writeAuditLog } from "./audit-log.mjs";
import { fetchTicket } from "./synthesis-fetch.mjs";
import { redactForWrite, MoneySurvivedError } from "../lib/brain/synthesis-redact.ts";
import { scanDocument, assertNoSecrets, piiMode, SecretSurvivedError } from "../lib/brain/pii-scan.ts";

export const SOURCE_KEY = "ticket_synthesis";
export const WRITER_VERSION = "16.E.6-1";
const FRESHDESK_PER_MINUTE = 40;
const THROTTLE_MS = Math.ceil(60000 / FRESHDESK_PER_MINUTE) + 100;
/** A per-candidate writer, not a bulk fetcher — sampleCap (12, at seed time) is the real cap; this is a second, independent ceiling. */
const HARD_MAX_BODIES = 15;

export const AGENT_GENERATED_BANNER =
  "**AGENT-GENERATED — synthesized automatically from resolved support tickets, not written or reviewed by a " +
  "person. Truth rank 4 (`agent_knowledge`, origin `agent_synthesis`) — outranked by any human-approved SOP or " +
  "system-of-record fact, and must never be quoted as current Verz policy or procedure.**\n\n";

const CANDIDATE_COLUMNS_BASE =
  "id, run_id, shape_key, label, ticket_count, distinct_clients, distinct_sender_domains, first_seen, last_seen, sample_freshdesk_ids, sample_subjects, status";
const CANDIDATE_COLUMNS_FULL = `${CANDIDATE_COLUMNS_BASE}, synthesized_document_id, synthesized_at`;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Trim to N chars without cutting mid-word where avoidable. Always marks a cut. */
export function excerpt(text, max) {
  const s = String(text ?? "").trim();
  if (s.length <= max) return s || "(empty body)";
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut}…`;
}

/**
 * THE MECHANICAL DRAFT — see the file header. Pure function: candidate row in,
 * fetched ticket bodies in, `{title, content, context}` out. No I/O, so the
 * eval can call it directly against constructed input.
 */
export function buildSynthesisDraft(candidate, fetched) {
  const span = `${String(candidate.first_seen ?? "").slice(0, 10)} .. ${String(candidate.last_seen ?? "").slice(0, 10)}`;
  const title = `Ticket pattern: ${candidate.label || candidate.shape_key}`;

  const lines = [];
  lines.push("## Pattern");
  lines.push(
    `"${candidate.shape_key}" recurs ${candidate.ticket_count} time(s) across ${candidate.distinct_clients} ` +
      `client(s) and ${candidate.distinct_sender_domains} sender domain(s), ${span}.`
  );
  lines.push("");
  lines.push(`## Observed examples (${fetched.length} of ${candidate.ticket_count} sampled)`);
  for (const t of fetched) {
    lines.push("");
    lines.push(`### Ticket ${t.freshdeskId} — ${t.subject ?? "(no subject)"}`);
    lines.push(excerpt(t.text, 700));
  }
  lines.push("");
  lines.push("## Note");
  lines.push(
    "This is a MECHANICAL draft: the pattern above and the ticket count are computed, and the excerpts are the " +
      "actual sampled ticket bodies, redacted before this document was written. Nothing here has been turned into " +
      "a procedure by a human or a model — read it as raw material for someone who knows how Verz actually handles " +
      "this, not as the answer itself."
  );

  return {
    title,
    content: lines.join("\n"),
    context: {
      candidate: {
        shape_key: candidate.shape_key,
        ticket_count: candidate.ticket_count,
        distinct_clients: candidate.distinct_clients,
        distinct_sender_domains: candidate.distinct_sender_domains,
        first_seen: candidate.first_seen,
        last_seen: candidate.last_seen,
      },
      sampled_tickets: fetched.map((t) => ({ freshdesk_ticket_id: t.freshdeskId, subject: t.subject })),
    },
  };
}

let lastFetchAt = 0;
async function throttledFetch(env, id) {
  const wait = THROTTLE_MS - (Date.now() - lastFetchAt);
  if (wait > 0) await sleep(wait);
  lastFetchAt = Date.now();
  return fetchTicket(env, id);
}

/** Fetch every id, skipping (not aborting on) an individual failure. */
export async function fetchSamples(env, ids, maxBodies) {
  const capped = ids.slice(0, Math.min(ids.length, maxBodies ?? HARD_MAX_BODIES, HARD_MAX_BODIES));
  const out = [];
  for (const id of capped) {
    try {
      out.push(await throttledFetch(env, id));
    } catch (e) {
      console.log(`  SKIP ticket ${id} — ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  return out;
}

/**
 * THE SCAN MODE — same read as sync-lark-wiki.mjs, verbatim: settings row is
 * the authority, env var is the floor, code default is `enforce`. A missing
 * row is fine (0127 may not be applied); a failing query is not.
 */
export async function readPiiMode(sb, env) {
  let modeRaw = env.BRAIN_PII_SCAN ?? null;
  const { data, error } = await sb.from("settings").select("value").eq("key", "BRAIN_PII_SCAN").maybeSingle();
  if (error && error.code !== "PGRST116") throw new Error(`read BRAIN_PII_SCAN: ${error.message}`);
  if (data?.value != null) modeRaw = data.value;
  return piiMode(modeRaw);
}

/**
 * Select candidates, tolerating a database where 0139 has not been applied
 * yet — the two bookkeeping columns are then absent and default to null
 * rather than failing every call this script makes.
 */
async function selectCandidates(sb, applyFilter) {
  let { data, error } = await applyFilter(sb.from("synthesis_candidates").select(CANDIDATE_COLUMNS_FULL));
  if (error && /column .* does not exist/i.test(error.message)) {
    ({ data, error } = await applyFilter(sb.from("synthesis_candidates").select(CANDIDATE_COLUMNS_BASE)));
    if (!error) data = (data ?? []).map((c) => ({ ...c, synthesized_document_id: null, synthesized_at: null }));
  }
  if (error) throw new Error(`synthesis_candidates: ${error.message}`);
  return data ?? [];
}

export async function loadRun(sb, runId) {
  let q = sb.from("synthesis_runs").select("id, measured_at, selector_version, corpus_rows, candidates");
  q = runId ? q.eq("id", runId) : q.order("measured_at", { ascending: false }).limit(1);
  const { data, error } = await q;
  if (error) {
    if (/does not exist|could not find the (table|relation)/i.test(error.message)) {
      console.error("synthesis_runs does not exist. Apply supabase/migrations/0124_ticket_synthesis.sql, then npm run synthesis:seed.");
      return null;
    }
    throw new Error(`synthesis_runs: ${error.message}`);
  }
  const run = (data ?? [])[0];
  if (!run) console.error(runId ? `No run ${runId}.` : "No run to synthesize from. Run npm run synthesis:seed first.");
  return run ?? null;
}

/** Exact shape_key wins outright; else a unique substring; else refuse — same rule as synthesis-decide.mjs. */
export function matchCandidate(candidates, shape) {
  const exact = candidates.filter((c) => c.shape_key === shape);
  const matches = exact.length === 1 ? exact : candidates.filter((c) => c.shape_key.includes(shape));
  if (matches.length === 0) throw new Error(`No candidate matches ${JSON.stringify(shape)}.`);
  if (matches.length > 1) {
    throw new Error(
      `${JSON.stringify(shape)} matches ${matches.length} candidates, refusing to guess: ` +
        matches.map((c) => `"${c.shape_key}"`).join(", ")
    );
  }
  return matches[0];
}

/**
 * THE WHOLE PIPELINE FOR ONE CANDIDATE, MINUS THE WRITE. Exported so the eval
 * calls exactly this — gate, fetch, draft, redact, scan — rather than
 * re-deriving any part of it. Does not touch the database except to fetch
 * Freshdesk bodies and (via readPiiMode) read one settings row.
 */
export async function synthesizeCandidate(sb, env, candidate, opts = {}) {
  if (candidate.status !== "approved") {
    throw new Error(
      `refusing: candidate "${candidate.shape_key}" is ${candidate.status}, not approved. Approval at ` +
        `/admin/synthesis (npm run synthesis:decide) is what authorises the Freshdesk fetch — migration 0124: ` +
        `"approval gates the fetch, not the other way round."`
    );
  }
  if (candidate.synthesized_document_id && !opts.force) {
    throw new Error(
      `refusing: candidate "${candidate.shape_key}" was already synthesized (document ${candidate.synthesized_document_id}). Pass --force to re-synthesize.`
    );
  }

  let fetched = [];
  let draft = opts.draft;
  if (!draft) {
    const ids = candidate.sample_freshdesk_ids ?? [];
    if (!ids.length) throw new Error(`candidate "${candidate.shape_key}" carries no sample_freshdesk_ids to fetch.`);
    console.log(`  fetching up to ${Math.min(ids.length, opts.maxBodies ?? HARD_MAX_BODIES)} Freshdesk bodies at <=${FRESHDESK_PER_MINUTE}/min...`);
    fetched = await fetchSamples(env, ids, opts.maxBodies);
    if (!fetched.length) throw new Error(`every Freshdesk fetch for "${candidate.shape_key}" failed; refusing to write an empty document.`);
    draft = buildSynthesisDraft(candidate, fetched);
  }

  // MONEY FIRST, AND NEVER CAUGHT HERE. redactForWrite throws MoneySurvivedError
  // if a figure is still present after redaction — the exact failure 16.E.6's
  // own text is about, and a writer that swallowed this and wrote anyway would
  // recreate it with a redaction step bolted on for show.
  const redacted = redactForWrite({
    title: draft.title,
    content: `${AGENT_GENERATED_BANNER}${draft.content}`,
    context: draft.context,
  });

  const mode = await readPiiMode(sb, env);
  const scan = scanDocument({ title: redacted.entry.title, content: redacted.entry.content }, mode);
  if (mode === "enforce") assertNoSecrets(scan); // throws SecretSurvivedError, also never caught here.

  const row = {
    doc_type: "synthesis",
    title: scan.title,
    source: SOURCE_KEY,
    source_url: `synthesis://candidate/${candidate.id}`,
    content: scan.content,
    tags: ["agent-generated", "ticket-synthesis", `shape:${candidate.shape_key}`.slice(0, 80)],
    // Explicit rather than relied-upon — see the file header on why this is
    // correct whether or not migration 0139 has been applied yet.
    department_key: "maintenance",
    shared_at: null,
    shared_by: null,
    pii_verdict: mode === "off" ? null : scan.verdict,
    pii_scanned_at: mode === "off" ? null : new Date().toISOString(),
  };

  return { row, redacted, scan, fetched, mode };
}

export async function writeDocument(sb, row) {
  const { data, error } = await sb.from("knowledge_documents").upsert(row, { onConflict: "source,source_url" }).select("id").single();
  if (error) throw new Error(`upsert knowledge_documents: ${error.message}`);
  return data.id;
}

/** Best-effort: tolerates 0139 not being applied yet. Returns whether it actually recorded anything. */
export async function markCandidateSynthesized(sb, candidateId, documentId) {
  const { error } = await sb
    .from("synthesis_candidates")
    .update({ synthesized_document_id: documentId, synthesized_at: new Date().toISOString() })
    .eq("id", candidateId);
  if (error) {
    if (/column .* does not exist|could not find/i.test(error.message)) return false;
    throw new Error(`update synthesis_candidates: ${error.message}`);
  }
  return true;
}

async function runOne(sb, env, run, candidate, opts) {
  console.log(`\n"${candidate.shape_key}" — ${candidate.ticket_count} tickets, ${candidate.distinct_clients}cl/${candidate.distinct_sender_domains}dom`);
  const { row, redacted, scan, fetched, mode } = await synthesizeCandidate(sb, env, candidate, opts);

  if (opts.dryRun) {
    console.log("  --dry-run, nothing written. The row would be:");
    console.log(JSON.stringify({ ...row, content: `${row.content.slice(0, 300)}…` }, null, 2));
    return null;
  }

  const documentId = await writeDocument(sb, row);
  const bookkept = await markCandidateSynthesized(sb, candidate.id, documentId);

  await writeAuditLog(sb, {
    actorType: "system",
    entityTable: "knowledge_documents",
    entityId: documentId,
    action: candidate.synthesized_document_id ? "update" : "create",
    before: null,
    after: { title: row.title, department_key: row.department_key, shared_at: row.shared_at, pii_verdict: row.pii_verdict },
    metadata: {
      roadmap: "16.E.6 / 16.E.7",
      run_id: run.id,
      candidate_id: candidate.id,
      shape_key: candidate.shape_key,
      freshdesk_ids_fetched: fetched.map((f) => f.freshdeskId),
      money_removed: redacted.removed.length,
      pii_verdict: scan.verdict,
      pii_mode: mode,
      writer_version: WRITER_VERSION,
    },
  });

  console.log(
    `  wrote knowledge_documents ${documentId} (${row.content.length} chars, pii ${scan.verdict}, money removed ` +
      `${redacted.removed.length}, candidate bookkeeping ${bookkept ? "recorded" : "SKIPPED — 0139 not applied"})`
  );
  return documentId;
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  const runId = arg("run-id");
  const shape = arg("shape");
  const allApproved = process.argv.includes("--all-approved");
  const dryRun = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  const maxBodiesArg = arg("max-bodies");
  const maxBodies = maxBodiesArg ? Number(maxBodiesArg) : undefined;
  const draftFile = arg("draft-file");

  if (!shape && !allApproved) {
    console.error('Pass --shape "<shape key or unique substring>" or --all-approved.');
    process.exitCode = 2;
    return;
  }

  const run = await loadRun(sb, runId);
  if (!run) {
    process.exitCode = 2;
    return;
  }

  let draft = null;
  if (draftFile) {
    const parsed = JSON.parse(readFileSync(draftFile, "utf8"));
    if (!parsed.title || !parsed.content) throw new Error('--draft-file must contain {"title": "...", "content": "..."}');
    draft = parsed;
  }

  if (shape) {
    const candidates = await selectCandidates(sb, (q) => q.eq("run_id", run.id));
    const candidate = matchCandidate(candidates, shape);
    await runOne(sb, env, run, candidate, { dryRun, force, maxBodies, draft });
    return;
  }

  const candidates = await selectCandidates(sb, (q) => q.eq("run_id", run.id).eq("status", "approved"));
  const todo = candidates.filter((c) => force || !c.synthesized_document_id);
  console.log(`run ${run.id}: ${candidates.length} approved, ${todo.length} to synthesize${force ? " (--force)" : ""}.`);

  const results = { ok: 0, failed: 0 };
  for (const c of todo) {
    try {
      await runOne(sb, env, run, c, { dryRun, force, maxBodies, draft: null });
      results.ok++;
    } catch (e) {
      results.failed++;
      console.error(`  FAILED "${c.shape_key}": ${e.message}`);
    }
  }
  console.log(`\n${results.ok} synthesized, ${results.failed} failed, ${candidates.length - todo.length} already done.`);
  if (results.failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (e) {
    const refused = e instanceof MoneySurvivedError || e instanceof SecretSurvivedError;
    console.error(`\n${refused ? "REFUSED" : "ERROR"}: ${e.message}`);
    process.exitCode = 1;
  }
}
