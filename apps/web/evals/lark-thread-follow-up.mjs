#!/usr/bin/env node
/**
 * A follow-up inside MIRA's own thread must be heard WITHOUT a fresh @-mention.
 *
 *   node evals/lark-thread-follow-up.mjs
 *   BRAIN_URL=http://localhost:3001 node evals/lark-thread-follow-up.mjs
 *
 * Rupash, 2026-09-02: *"when somebody tag MIRA in the group then MIRA reply in
 * thread and then when the same person reply in the same thread where MIRA
 * reply without tagging MIRA then MIRA doesn't reply."*
 *
 * ── WHY THIS IS A SEPARATE SUITE FROM `eval:mention-gate` ─────────────────
 *
 * That one proves the gate REFUSES. This one proves it lets the right thing
 * through, and the two need different fixtures: the exception reads
 * `lark_events`, so a passing case has to have a real answered turn to be a
 * follow-up TO. Bolting a database dependency onto the pure-HTTP suite would
 * make a suite that needs no credentials start needing them.
 *
 * ── THE CASE THAT MATTERS IS CASE 3, AND THAT IS NOT A COINCIDENCE ────────
 *
 * `lark-mention-gate.mjs` says it in its own header: *"a gate that correctly
 * refuses everything is indistinguishable from a gate that works"* — its first
 * version refused MIRA herself and both refusal cases passed, which is what
 * made it look finished. The exception being added here has exactly that
 * shape. Its refusal cases (1 and 2) pass against the OLD code too. Only case
 * 3 can tell the fix from the bug.
 *
 * ── IT WRITES ONE ROW AND DELETES IT ──────────────────────────────────────
 *
 * A fixture row on `lark_events` — a log table — in the chat id the mention
 * gate suite already uses, which is deliberately NOT approved, so nothing can
 * reach a group people are working in. Removed in a `finally`, and the ids
 * carry an `eval-` prefix so a crashed run leaves something searchable rather
 * than something anonymous.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI supplies them directly */
}

// Live suite: it posts to a deployed webhook and writes a fixture row, so it
// self-skips under the flag CI sets rather than failing for want of secrets.
if (env.GATE_OFFLINE === "1") {
  console.log("eval:thread-follow-up — skipped (GATE_OFFLINE=1)");
  process.exit(0);
}

const BASE = env.BRAIN_URL || "https://verz-company-brain-v2.vercel.app";
const TOKEN = env.LARK_VERIFICATION_TOKEN;
const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
for (const [name, v] of [
  ["LARK_VERIFICATION_TOKEN", TOKEN],
  ["NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL],
  ["SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY],
]) {
  if (!v) {
    console.error(`${name} is required`);
    process.exit(1);
  }
}

// Every script here that writes names its target first. This one writes a
// fixture row, so the rule applies to it too.
const ref = SUPABASE_URL.match(/https:\/\/([a-z0-9]+)\./)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: ${ref} is not v2`);
  process.exit(2);
}

const supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const STAMP = Date.now();
const CHAT = "oc_eval_chat_not_approved";
const SENDER = "ou_eval_sender_not_a_real_person";
const ROOT_MESSAGE = `om_eval_thread_root_${STAMP}`;
const SEED_EVENT = `eval-thread-seed-${STAMP}`;

/** Post one text message as Lark would, optionally as a reply in a thread. */
async function post(label, { rootId = null, mentions = [] } = {}) {
  const body = {
    schema: "2.0",
    header: {
      event_id: `eval-${label}-${STAMP}`,
      event_type: "im.message.receive_v1",
      token: TOKEN,
    },
    event: {
      sender: { sender_id: { open_id: SENDER } },
      message: {
        message_id: `om_eval_${label}_${STAMP}`,
        chat_id: CHAT,
        chat_type: "group",
        message_type: "text",
        content: JSON.stringify({ text: "and what about the hosting on that one?" }),
        mentions,
        ...(rootId ? { root_id: rootId } : {}),
      },
    },
  };
  const res = await fetch(`${BASE}/api/integrations/lark/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const CASES = [
  {
    name: "an unmentioned message with no thread at all is still ignored",
    args: {},
    expect: (r) => r.json.ignored === "not mentioned in a group chat",
    why: "The original gate. Maria writing to Poonam must still cost nothing.",
  },
  {
    name: "an unmentioned reply in somebody ELSE's thread is still ignored",
    args: { rootId: `om_eval_not_our_thread_${STAMP}` },
    expect: (r) => r.json.ignored === "not mentioned in a group chat",
    why: "A thread id is not a licence: the thread must be one MIRA answered.",
  },
  {
    name: "an unmentioned reply inside MIRA's OWN thread gets through the gate",
    args: { rootId: ROOT_MESSAGE },
    // Reaching the approval check IS the pass — the gate handed it on. Same
    // technique the mention-gate suite uses, and the same reason: it keeps the
    // eval from ever posting into a real group.
    expect: (r) => r.json.refused === "chat_not_approved",
    why: "THE ONE THAT DISTINGUISHES THE FIX FROM THE BUG. Cases 1-2 pass without it.",
  },
];

let passed = 0;
try {
  // The turn the follow-ups are following up ON.
  const { error: seedErr } = await supabase.from("lark_events").insert({
    event_id: SEED_EVENT,
    event_type: "im.message.receive_v1",
    chat_id: CHAT,
    message_id: ROOT_MESSAGE,
    sender_id: SENDER,
    question: "when does that client expire?",
    status: "answered",
    answered_at: new Date().toISOString(),
  });
  if (seedErr) {
    console.error("could not seed the answered turn:", seedErr.message);
    process.exit(1);
  }

  for (const c of CASES) {
    const label = c.name.replace(/\W+/g, "-").slice(0, 30);
    const r = await post(label, c.args);
    const ok = c.expect(r);
    if (ok) passed++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${c.name}`);
    if (!ok) console.log(`        expected per: ${c.why}\n        got: ${JSON.stringify(r.json)}`);
  }
} finally {
  // The seed, plus every row the three posts claimed on their way through.
  const { error: delErr } = await supabase
    .from("lark_events")
    .delete()
    .like("event_id", `eval-%-${STAMP}`);
  if (delErr) console.warn("  (cleanup left rows behind:", delErr.message, ")");
  await supabase.from("lark_events").delete().eq("event_id", SEED_EVENT);
}

console.log(`\n${passed}/${CASES.length} passed`);
process.exit(passed === CASES.length ? 0 : 1);
