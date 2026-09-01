/**
 * R42 — freeze the real questions people have actually asked into a corpus.
 *
 *   node scripts/corpus-build.mjs [--write]
 *
 * ── WHAT THIS IS, AND WHAT IT DELIBERATELY IS NOT ──────────────────────────
 *
 * It is NOT a second `eval-suite.ts`. That file holds nine v1 questions with
 * KNOWN CORRECT ANSWERS, graded against fixture dates, and it is the oracle.
 * Nine graded questions is a small oracle and it will stay small, because
 * every one of them costs a human deciding what the right answer is.
 *
 * This is the other half: **every real question, ungraded, used to detect
 * CHANGE rather than to judge correctness.** A regression corpus does not need
 * to know the right answer. It needs to know what the system said yesterday,
 * so that a change to the prompt, the model, the tools or the data can be
 * shown to have moved something — and a human then reviews only what moved
 * instead of re-reading ninety answers.
 *
 * That distinction is the whole design. Building an oracle for 93 questions
 * would take days and would go stale as the data changes underneath it;
 * building a change detector takes an afternoon and stays true.
 *
 * ── SELECTION, WHICH IS MEASURABLE RATHER THAN A MATTER OF TASTE ───────────
 *
 * - `source = 'human'` only. The eval suite's own runs are in this table too
 *   and feeding them back in would be a corpus of the corpus.
 * - At least 10 characters. The shortest real question on file is "ping".
 * - Not feedback. "wrong" and "thanks" are ratings, and `lib/brain/feedback`
 *   already owns the closed set that decides which is which — imported rather
 *   than re-listed here, because two lists that can disagree eventually do.
 * - Deduplicated on normalised text, so "SNM hosting?" and "snm  hosting ?"
 *   are one case.
 *
 * ── THE COUNT IN THE ROADMAP WAS WRONG, AND THIS IS WHY IT MATTERS ─────────
 *
 * R42 says "141 distinct real questions already sit in ai_conversations".
 * Measured 2026-09-01, from 133 human conversations: **93 distinct questions,
 * 90 after filtering**. The 141 was almost certainly counted across all
 * sources, where distinct questions number 255. Recorded here rather than
 * quietly building 90 and letting the roadmap keep promising 141 — a corpus
 * holding two-thirds of what its own documentation claims is exactly the gap
 * nobody re-measures.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const here = path.dirname(fileURLToPath(import.meta.url));
const WRITE = process.argv.includes("--write");
const OUT = path.resolve(here, "..", "evals", "corpus", "questions.json");

for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing Supabase credentials.");
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

/** The feedback vocabulary, imported so there is one list rather than two. */
const { detectFeedback } = await import("../lib/brain/feedback.ts").catch(() => ({ detectFeedback: null }));

const MIN_CHARS = 10;
const normalise = (q) => String(q ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * MY OWN PROBES, WHICH WERE LOGGED AS HUMAN QUESTIONS.
 *
 * Three of the first ninety turned out to be verification probes typed while
 * building the system — "16.A.16 cache verification probe: …", "16.F.17 live
 * verification: …". They carry `source = 'human'` because a person did type
 * them, and they are not questions anyone would ask.
 *
 * Left in, they would make the corpus partly a test of the tests, and the
 * roadmap-id prefix would eventually go stale and start reporting regressions
 * on a probe for an item that shipped weeks ago.
 *
 * Matched on the roadmap-id prefix and the two probe phrasings rather than on
 * anything vaguer — a broad "looks internal" filter would quietly drop real
 * questions, and losing a real question from a regression corpus is silent.
 */
const IS_PROBE = /^\s*\d+\.[A-Z0-9]+(\.\d+)*\s|verification probe|live verification|cache verification/i;

const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await supabase
    .from("ai_conversations")
    .select("id, question, created_at, source, channel_key")
    .eq("source", "human")
    .order("created_at", { ascending: true })
    .range(from, from + 999);
  if (error) throw new Error(error.message);
  rows.push(...(data ?? []));
  if ((data ?? []).length < 1000) break;
}

const seen = new Map();
const rejected = { tooShort: 0, feedback: 0, duplicate: 0, empty: 0, probe: 0 };

for (const r of rows) {
  const q = String(r.question ?? "").trim();
  if (!q) {
    rejected.empty++;
    continue;
  }
  if (q.length < MIN_CHARS) {
    rejected.tooShort++;
    continue;
  }
  // If the shared detector is unavailable, DO NOT silently fall back to a
  // hand-written list here — that is exactly the second-source-of-truth this
  // repository keeps paying for. Fail loudly instead.
  if (detectFeedback == null) {
    console.error("Could not load the feedback detector; refusing to guess which messages are ratings.");
    process.exit(2);
  }
  if (detectFeedback(q) !== null) {
    rejected.feedback++;
    continue;
  }
  if (IS_PROBE.test(q)) {
    rejected.probe++;
    continue;
  }
  const k = normalise(q);
  if (seen.has(k)) {
    rejected.duplicate++;
    continue;
  }
  seen.set(k, { question: q, first_asked: r.created_at, channel: r.channel_key });
}

const corpus = {
  // A generated-at stamp would make every regeneration a diff even when the
  // question set is identical, which is the opposite of what a reviewable
  // baseline needs. The question list IS the version.
  note: "Real questions asked by people, frozen for regression detection. Generated by scripts/corpus-build.mjs — do not hand-edit.",
  selection: `source=human, >=${MIN_CHARS} chars, not feedback, deduplicated on normalised text`,
  count: seen.size,
  questions: [...seen.values()].sort((a, b) => a.question.localeCompare(b.question)),
};

console.log(`${rows.length} human conversations`);
console.log(`  rejected: ${rejected.empty} empty · ${rejected.tooShort} under ${MIN_CHARS} chars · ${rejected.feedback} feedback · ${rejected.probe} internal probes · ${rejected.duplicate} duplicates`);
console.log(`  corpus:   ${corpus.count} distinct questions`);

if (!WRITE) {
  console.log("\n(dry run — pass --write to update evals/corpus/questions.json)");
  process.exit(0);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const before = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { questions: [] };
const beforeSet = new Set(before.questions.map((q) => normalise(q.question)));
const afterSet = new Set(corpus.questions.map((q) => normalise(q.question)));
const added = [...afterSet].filter((q) => !beforeSet.has(q));
const removed = [...beforeSet].filter((q) => !afterSet.has(q));

fs.writeFileSync(OUT, JSON.stringify(corpus, null, 2) + "\n");
console.log(`\nwritten: ${path.relative(process.cwd(), OUT)}`);
console.log(`  +${added.length} new question(s), -${removed.length} removed`);
// A question LEAVING the corpus is worth naming. It should only happen if a
// conversation row was deleted, which is not something this system does — so
// a removal is a signal about the database, not about the corpus.
for (const q of removed.slice(0, 5)) console.log(`  REMOVED: ${q.slice(0, 80)}`);
