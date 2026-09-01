#!/usr/bin/env node
/**
 * Put the three maintenance package brochures into the knowledge corpus.
 *
 *   node scripts/seed-package-brochures.mjs           # DRY RUN — writes nothing
 *   node scripts/seed-package-brochures.mjs --apply   # writes
 *   node scripts/seed-package-brochures.mjs --json    # machine-readable plan
 *
 * The content is `lib/brain/package-brochures.ts`, which carries the reasoning
 * for what is in the documents. This file carries only the reasoning for how
 * they are written.
 *
 * ── RE-RUNNABLE, BECAUSE A BROCHURE IS REISSUED ─────────────────────────────
 *
 * Upserts on `(source, source_url)` — the partial unique index from 0052, whose
 * whole point is that ingesting twice is not the same as ingesting twice as
 * much. Prices change once a year and the next person to edit
 * `package-brochures.ts` must be able to run this and get an UPDATE, not a
 * fourth WordPress document ranking beside the other three.
 *
 * That index is PARTIAL — `where source_url is not null` — which is why every
 * brochure carries a `source_url` even though none of them has a real URL. A
 * null there would silently opt the row out of its own identity.
 *
 * ── DRY RUN IS THE DEFAULT ──────────────────────────────────────────────────
 *
 * Same call as `renewal-seed.mjs`. Everything except the write happens either
 * way, including the comparison against what is already stored, so the diff a
 * dry run prints is a real measurement and not a rehearsal.
 *
 * ── `shared_at` IS WRITTEN HERE, AND ONLY ON FIRST INSERT ───────────────────
 *
 * 0123 is emphatic that publication is a human act, and `sync-lark-wiki.mjs`
 * refuses to put `shared_at` in its payload at all — because on a re-run it
 * would un-publish 15 SOPs and the only symptom would be MIRA telling 126
 * people it has nothing on file.
 *
 * This seeder does write it, once, and the difference is worth stating rather
 * than assuming: there is no publish control anywhere in the console (grep
 * `shared_at` across `app/` — the only hits are prose and `null`), so a
 * document seeded unpublished is a document NOBODY can make visible without a
 * script. `department_row_visible()` returns false for unowned-and-unpublished
 * and false for a non-member of the owning department, so three brochures with
 * `shared_at` null would be retrievable by nobody outside Maintenance and
 * invisible to the Sales colleague who gets asked the price.
 *
 * The human act is Rupash's instruction to make these answerable by staff, and
 * it is recorded as such: `shared_by` is his employee row, not null. Migration
 * 0123's own backfill left `shared_by` null precisely because no person had
 * authored those publications; one has authored this.
 *
 * **And it is written only when the row is new.** On an update the seeder reads
 * back what is stored and leaves `shared_at`/`shared_by` exactly as found, so
 * a later decision to un-publish a brochure survives the next content edit.
 * That is the same rule the wiki sync follows, reached from the other side.
 *
 * ── WHAT IT WILL NOT DO ─────────────────────────────────────────────────────
 *
 * * Writes only `knowledge_documents`, plus one audit row. It never touches
 *   `knowledge_chunks` — `npm run embed:knowledge` owns those, detects the
 *   changed documents by content hash, and is the one place that decides what
 *   a chunk is.
 * * Never deletes. A brochure removed from `PACKAGE_BROCHURES` is reported as
 *   an orphan and left alone; deleting a knowledge document is a soft delete
 *   with an audit row holding the only copy of the text (0062), and that is a
 *   decision for the console, not for a seeder.
 * * Refuses a project that is not v2, via `v2Client()`.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { writeAuditLog } from "./audit-log.mjs";
import {
  PACKAGE_BROCHURES,
  BROCHURE_SOURCE,
  brochureSourceUrl,
} from "../lib/brain/package-brochures.ts";

const APPLY = process.argv.includes("--apply");
const JSON_OUT = process.argv.includes("--json");

/**
 * Rupash. The author of the decision to publish these company-wide, named
 * because `shared_by` exists to answer "who shared this" and a null there
 * would make the one publication with an author look like the sixteen without.
 * Resolved by email at run time rather than hardcoded as a uuid: a uuid in a
 * script is a value nobody can check by reading it.
 */
const PUBLISHER_EMAIL = "rupash@verzdesign.com";

const COLUMNS =
  "id, doc_type, title, source, source_url, content, tags, department_key, shared_at, shared_by, deleted_at, updated_at";

export async function planBrochures(sb) {
  const urls = PACKAGE_BROCHURES.map((b) => brochureSourceUrl(b.slug));

  // Destructure and check `error`. A bad column name comes back as an error
  // with `data` null, which reads exactly like "no rows" — four bugs in one day
  // came from skipping this check.
  const { data: existing, error } = await sb
    .from("knowledge_documents")
    .select(COLUMNS)
    .eq("source", BROCHURE_SOURCE);
  if (error) throw new Error(`read failed: ${error.message}`);

  const byUrl = new Map((existing ?? []).map((d) => [d.source_url, d]));

  const plan = PACKAGE_BROCHURES.map((b) => {
    const source_url = brochureSourceUrl(b.slug);
    const prior = byUrl.get(source_url) ?? null;
    const changed =
      !prior ||
      prior.title !== b.title ||
      prior.doc_type !== b.docType ||
      prior.content !== b.content ||
      JSON.stringify(prior.tags ?? []) !== JSON.stringify(b.tags);

    return {
      slug: b.slug,
      source_url,
      action: !prior ? "insert" : changed ? "update" : "unchanged",
      title: b.title,
      chars: b.content.length,
      priorChars: prior?.content?.length ?? null,
      // Only meaningful on an insert; on an update the stored value wins.
      priorSharedAt: prior?.shared_at ?? null,
      priorDeletedAt: prior?.deleted_at ?? null,
    };
  });

  // A manual document that is not one of ours — the hand-seeded Cloudflare
  // note is one — is reported, never touched. Named so nobody reads a count of
  // three against a table of four and goes looking for a bug.
  const orphans = (existing ?? [])
    .filter((d) => !urls.includes(d.source_url))
    .map((d) => ({ title: d.title, source_url: d.source_url }));

  return { plan, orphans };
}

async function main() {
  const env = loadEnvLocal();
  const sb = v2Client(env);

  const { plan, orphans } = await planBrochures(sb);

  const { data: publisher, error: pubError } = await sb
    .from("employees")
    .select("id, full_name")
    .eq("email", PUBLISHER_EMAIL)
    .maybeSingle();
  if (pubError) throw new Error(`publisher lookup failed: ${pubError.message}`);
  if (!publisher) {
    // Refuse rather than fall back to null. A publication with no author is
    // the shape 0123 already has sixteen of, and adding a seventeenth by
    // accident would make "shared_by is set on every publication since" false.
    throw new Error(`REFUSING: no employee row for ${PUBLISHER_EMAIL} — shared_by would be null`);
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({ plan, orphans, publisher: publisher.id }, null, 1));
    return;
  }

  console.log(`Maintenance package brochures → knowledge_documents\n`);
  for (const p of plan) {
    const size =
      p.priorChars === null
        ? `${p.chars} chars`
        : p.priorChars === p.chars
          ? `${p.chars} chars`
          : `${p.priorChars} → ${p.chars} chars`;
    console.log(`  ${p.action.padEnd(9)} ${p.slug.padEnd(10)} ${size.padEnd(22)} ${p.title}`);
    if (p.priorDeletedAt) {
      console.log(`            ^ NOTE: this row is soft-deleted. The upsert restores its content but NOT its visibility — clear deleted_at in the console.`);
    }
  }
  for (const o of orphans) {
    console.log(`  ignored   ${o.source_url ?? "(no source_url)"} — ${o.title}`);
  }

  const writes = plan.filter((p) => p.action !== "unchanged");
  if (!writes.length) {
    console.log(`\nNothing to write — all ${plan.length} brochures match what is stored.`);
    return;
  }

  if (!APPLY) {
    console.log(`\nDry run — nothing written. ${writes.length} document(s) would change. Re-run with --apply.`);
    return;
  }

  const now = new Date().toISOString();
  const payload = PACKAGE_BROCHURES.map((b) => {
    const p = plan.find((x) => x.slug === b.slug);
    const row = {
      doc_type: b.docType,
      title: b.title,
      source: BROCHURE_SOURCE,
      source_url: brochureSourceUrl(b.slug),
      content: b.content,
      tags: b.tags,
      // Forced by trg_knowledge_department_from_source only for a source that
      // IS a connection key; `manual` is not, so this line is the one that
      // decides ownership. Stated here rather than left to a default.
      department_key: "maintenance",
      updated_at: now,
    };
    // First insert publishes. An existing row keeps whatever publication state
    // it has — including none, if somebody un-published it on purpose.
    if (p.action === "insert") {
      row.shared_at = now;
      row.shared_by = publisher.id;
    }
    return row;
  });

  const { error: upsertError } = await sb
    .from("knowledge_documents")
    .upsert(payload, { onConflict: "source,source_url" });
  if (upsertError) throw new Error(`upsert failed: ${upsertError.message}`);

  const { count } = await sb
    .from("knowledge_documents")
    .select("id", { count: "exact", head: true });
  console.log(`\nWritten. knowledge_documents now holds ${count} document(s).`);

  await writeAuditLog(sb, {
    actorType: "system",
    actorId: "seed-package-brochures",
    entityTable: "knowledge_documents",
    entityId: "package_brochures",
    action: "update",
    after: {
      documents: plan.map((p) => ({ slug: p.slug, action: p.action, chars: p.chars })),
      department_key: "maintenance",
      shared_by: publisher.id,
    },
  });

  console.log(`\nNEXT: npm run embed:knowledge  — the vector arm cannot see a document with no chunks.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
