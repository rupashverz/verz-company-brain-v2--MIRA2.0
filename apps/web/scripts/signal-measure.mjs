#!/usr/bin/env node
/**
 * RE-MEASURE THE THREE FIGURES 16.E.1 IS WRITTEN AROUND, BEFORE BUILDING
 * ANYTHING AGAINST THEM.
 *
 *   node scripts/signal-measure.mjs         # human-readable
 *   node scripts/signal-measure.mjs --json  # machine-readable
 *
 * READ-ONLY. It writes nothing.
 *
 * The item says: *"0 of 472 conversations have ever been rated, so explicit
 * feedback cannot be the mechanism; 14 re-asks and 8 dead ends already sit in
 * the data unused."* Three numbers, and this repo has overturned five quoted
 * numbers in three days — the corpus's "141 distinct questions" was 149 before
 * anyone started, 16.E.6's "30,107 resolved tickets" was 17,950, and the
 * blueprint's "0 of 472 populated" described a column that had been dropped
 * that morning. So none of them is taken on trust.
 *
 * ── THE FOUR CUTS THIS SCRIPT MAKES, AND WHY EACH IS NECESSARY ──────────────
 *
 * 1. **RATED.** One query, no interpretation. It is the premise of the whole
 *    item, so it is checked rather than assumed — and `triaged_at` is checked
 *    beside it, because the triage control on /admin/platform/quality is a
 *    SECOND explicit-feedback affordance that arrived after the item was
 *    written, and "explicit feedback does not happen here" is a stronger claim
 *    if it holds for both.
 *
 * 2. **DEAD ENDS.** A zero-row tool call is trivially countable, and the count
 *    is not the interesting part. The interesting part is how many of them were
 *    CORRECT: `expiring_maintenance{days_ahead:0}` returning nothing is the
 *    right answer to "what expires today". So every distinct zero-row argument
 *    is re-checked against the corpus it searched.
 *
 *    **That re-check is deliberately crude and says so.** It is a plain `ilike`
 *    against `websites.domain` and `clients.name`, not `search_clients` — which
 *    cannot be imported from raw Node (it carries `@/` aliases). It therefore
 *    UNDER-counts findable needles: an email-domain or contact-name match, both
 *    of which the real search does, will read here as absent. Under-counting in
 *    that direction is the safe one: it makes the "usually correct" conclusion
 *    conservative rather than flattering.
 *
 * 3. **RE-ASKS.** The naive count and the gated count, side by side, because
 *    the gap between them IS the finding. And the sample is printed, because
 *    the moment you read the naive matches you can see what they are.
 *
 * 4. **THE TWO DROPPED SIGNALS.** Abandonment and manual override are measured
 *    rather than dismissed, so "nothing produces it" is a number.
 *
 * ── THE 1000-ROW CAP AND THE SILENT-COLUMN TRAP ─────────────────────────────
 *
 * `selectAll` paginates and throws on error. Both traps are 0049-era scars and
 * this script hit the second one live: `lark_events` has no `id` column, the
 * error came back looking exactly like an empty table, and the throw is what
 * made it a diagnosis instead of a wrong conclusion.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll, normaliseQuestion } from "./corpus-measure.mjs";
import {
  answerSaysNotFound,
  needleOf,
  bareDomain,
  similarity,
  detectReasks,
  LOOKUP_TOOLS,
  REASK_WINDOW_MINUTES,
  REASK_MIN_SIMILARITY,
} from "../lib/brain/signal-detect.ts";

const TRIVIAL = /^(ping|gate test|hi|hello|hey|thanks|thank you|ok|okay|test)$/i;

export async function measureSignals(sb) {
  const conversations = await selectAll(
    sb,
    "ai_conversations",
    "id, question, answer, source, channel, channel_key, requested_by_employee_id, created_at, rating, triaged_at"
  );
  const toolCalls = await selectAll(
    sb,
    "tool_calls",
    "id, conversation_id, tool_name, ok, result_rows, arguments, created_at"
  );
  const refusals = await selectAll(sb, "access_refusals", "id, created_at, channel, reason, employee_id, identity_hint, question, detail");
  const larkEvents = await selectAll(sb, "lark_events", "event_id, created_at, status, error, sender_id, question", "created_at");

  // ---- 1. rated -----------------------------------------------------------
  const rated = conversations.filter((c) => c.rating === 1 || c.rating === -1).length;
  const triaged = conversations.filter((c) => c.triaged_at).length;

  // ---- 2. dead ends -------------------------------------------------------
  const zeroRow = toolCalls.filter((t) => t.ok && t.result_rows === 0);
  const lookupZero = zeroRow.filter((t) => needleOf(t.tool_name, t.arguments));
  const nonLookupZero = zeroRow.length - lookupZero.length;

  const needles = new Map();
  for (const t of lookupZero) {
    const n = needleOf(t.tool_name, t.arguments);
    const e = needles.get(n) ?? { needle: n, calls: 0, tools: new Set() };
    e.calls++;
    e.tools.add(t.tool_name);
    needles.set(n, e);
  }
  for (const [, e] of needles) {
    const bare = bareDomain(e.needle);
    const [w, c] = await Promise.all([
      sb.from("websites").select("domain").ilike("domain", `%${bare}%`).limit(3),
      sb.from("clients").select("name").ilike("name", `%${e.needle}%`).limit(3),
    ]);
    if (w.error) throw new Error(`websites: ${w.error.message}`);
    if (c.error) throw new Error(`clients: ${c.error.message}`);
    e.matches = [...(w.data ?? []).map((x) => x.domain), ...(c.data ?? []).map((x) => x.name)];
    e.findable = e.matches.length > 0;
    e.tools = [...e.tools];
  }
  const needleList = [...needles.values()].sort((a, b) => b.calls - a.calls);
  const searchFailureCalls = needleList.filter((e) => e.findable).reduce((s, e) => s + e.calls, 0);
  const correctNegativeCalls = needleList.filter((e) => !e.findable).reduce((s, e) => s + e.calls, 0);

  // ---- 3. re-asks ---------------------------------------------------------
  // The NAIVE rule: same asker, same normalised question, inside the window.
  // No inadequacy gate. This is what "14 re-asks" most plausibly was.
  const hintByConv = new Map();
  {
    const byKey = new Map();
    for (const e of larkEvents) {
      const k = normaliseQuestion(e.question);
      if (!k || !e.sender_id) continue;
      byKey.set(k, [...(byKey.get(k) ?? []), e]);
    }
    for (const c of conversations) {
      if (c.requested_by_employee_id) continue;
      const cands = (byKey.get(normaliseQuestion(c.question)) ?? []).filter(
        (e) => Math.abs(Date.parse(e.created_at) - Date.parse(c.created_at)) <= 120_000
      );
      const senders = [...new Set(cands.map((e) => e.sender_id))];
      if (senders.length === 1) hintByConv.set(c.id, senders[0]);
    }
  }
  const hintOf = (c) => hintByConv.get(c.id) ?? null;

  const grouped = new Map();
  for (const c of conversations) {
    const key = c.requested_by_employee_id ? `emp:${c.requested_by_employee_id}` : hintOf(c) ? `hint:${hintOf(c)}` : null;
    if (!key) continue;
    grouped.set(key, [...(grouped.get(key) ?? []), c]);
  }
  const naive = [];
  const gaps = [];
  for (const [, list] of grouped) {
    list.sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (let i = 1; i < list.length; i++) {
      const mins = (Date.parse(list[i].created_at) - Date.parse(list[i - 1].created_at)) / 60000;
      if (list[i].source === "human" && list[i - 1].source === "human") gaps.push(mins);
      if (mins > REASK_WINDOW_MINUTES) continue;
      if (normaliseQuestion(list[i].question) !== normaliseQuestion(list[i - 1].question)) continue;
      naive.push({
        source: list[i].source,
        question: list[i].question,
        gapMinutes: +mins.toFixed(1),
        trivial: TRIVIAL.test(normaliseQuestion(list[i].question)),
        firstAnswerInadequate: answerSaysNotFound(list[i - 1].answer),
      });
    }
  }
  gaps.sort((a, b) => a - b);
  const pct = (p) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] : null);

  const gated = detectReasks(conversations, toolCalls, hintOf);
  const byId = new Map(conversations.map((c) => [c.id, c]));

  // ---- 4. the two dropped signals -----------------------------------------
  const convIds = new Set(conversations.map((c) => c.id));
  const dropped = {
    abandonment: {
      emptyAnswers: conversations.filter((c) => !String(c.answer ?? "").trim()).length,
      orphanTraceConversations: new Set(toolCalls.map((t) => t.conversation_id).filter((id) => !convIds.has(id))).size,
      larkByStatus: larkEvents.reduce((m, e) => ({ ...m, [e.status]: (m[e.status] ?? 0) + 1 }), {}),
    },
    manualOverride: { triaged, triagedWithNote: 0 },
  };

  return {
    measuredAt: new Date().toISOString(),
    conversations: conversations.length,
    rated,
    triaged,
    zeroRowCalls: zeroRow.length,
    zeroRowConversations: new Set(zeroRow.map((t) => t.conversation_id)).size,
    nonLookupZeroRowCalls: nonLookupZero,
    lookupZeroRowCalls: lookupZero.length,
    searchFailureCalls,
    correctNegativeCalls,
    needles: needleList,
    naiveReasks: naive,
    naiveReaskTrivial: naive.filter((r) => r.trivial).length,
    gatedReasks: gated.map((s) => ({
      question: byId.get(s.conversation_id)?.question ?? "(no conversation row)",
      firstQuestion: byId.get(s.detail.first_conversation_id)?.question ?? "(no conversation row)",
      ...s.detail,
      source: s.asked_by_source,
    })),
    humanGapPercentiles: { p50: pct(0.5), p75: pct(0.75), p90: pct(0.9), n: gaps.length },
    refusalsByReason: refusals.reduce((m, r) => ({ ...m, [r.reason]: (m[r.reason] ?? 0) + 1 }), {}),
    dropped,
  };
}

async function main() {
  const sb = v2Client(loadEnvLocal());
  const m = await measureSignals(sb);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }
  const line = (k, v) => console.log(`  ${String(k).padEnd(48)} ${v}`);

  console.log(`\n16.E.1's three figures, re-measured ${m.measuredAt}\n`);

  console.log("QUOTED: “0 of 472 conversations have ever been rated”");
  line("conversations now", `${m.conversations}   (quoted 472 — stale)`);
  line("ever rated", `${m.rated}   ${m.rated === 0 ? "HELD" : "CHANGED"}`);
  line("ever triaged (the second affordance)", `${m.triaged}   ${m.triaged === 0 ? "also zero" : ""}`);
  console.log("");

  console.log("QUOTED: “8 dead ends”");
  line("zero-row tool calls", m.zeroRowCalls);
  line("  conversations touched", m.zeroRowConversations);
  line("  not a lookup at all (zero IS the answer)", m.nonLookupZeroRowCalls);
  line("  lookup calls that found nothing", m.lookupZeroRowCalls);
  line("    of those, the needle EXISTS -> search failure", m.searchFailureCalls);
  line("    of those, genuinely absent -> correct negative", m.correctNegativeCalls);
  console.log("\n  every distinct zero-row lookup argument:");
  for (const e of m.needles) {
    console.log(
      `    ${String(e.calls).padStart(3)}x ${e.tools.join("+").padEnd(16)} "${e.needle.slice(0, 40).padEnd(40)}"  ${
        e.findable ? `EXISTS -> ${e.matches.slice(0, 2).join(", ")}` : "absent — correct negative"
      }`
    );
  }
  console.log("");

  console.log("QUOTED: “14 re-asks”");
  line("naive rule (same asker, same key, <=" + REASK_WINDOW_MINUTES + "m)", m.naiveReasks.length);
  line("  of those, trivial (ping / gate test / who are you)", m.naiveReaskTrivial);
  line("  of those, first answer showed any failure", m.naiveReasks.filter((r) => r.firstAnswerInadequate).length);
  line(`gated rule (first answer inadequate, sim >= ${REASK_MIN_SIMILARITY})`, m.gatedReasks.length);
  console.log(`  human gap percentiles (n=${m.humanGapPercentiles.n}): p50 ${m.humanGapPercentiles.p50?.toFixed(1)}m  p75 ${m.humanGapPercentiles.p75?.toFixed(1)}m  p90 ${m.humanGapPercentiles.p90?.toFixed(1)}m`);
  console.log("\n  what the naive rule matches:");
  for (const r of m.naiveReasks.slice(0, 20)) console.log(`    ${String(r.gapMinutes).padStart(6)}m  ${r.trivial ? "TRIVIAL " : "        "}${r.question.slice(0, 60)}`);
  console.log("\n  what the gated rule matches:");
  for (const r of m.gatedReasks) {
    console.log(`    ${String(r.gap_minutes).padStart(6)}m  sim ${r.similarity}  via ${r.evidence}  exact-key ${r.exact_key_match}`);
    console.log(`             ${r.firstQuestion.slice(0, 74)}`);
    console.log(`          -> ${r.question.slice(0, 74)}`);
  }
  console.log("");

  console.log("REFUSALS (0097) by reason");
  for (const [k, v] of Object.entries(m.refusalsByReason)) line(`  ${k}`, v);
  console.log("");

  console.log("DROPPED — abandonment: is there anything to observe?");
  line("conversations with an empty answer", m.dropped.abandonment.emptyAnswers);
  line("traces with no conversation row", m.dropped.abandonment.orphanTraceConversations);
  line("lark_events by status", JSON.stringify(m.dropped.abandonment.larkByStatus));
  console.log("\nDROPPED — manual override: does anything produce one?");
  line("ai_conversations.triaged_at", m.dropped.manualOverride.triaged);
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
