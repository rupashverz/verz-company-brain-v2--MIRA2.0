#!/usr/bin/env node
/**
 * MIRA must answer in a group ONLY when she is the one @-mentioned.
 *
 *   node evals/lark-mention-gate.mjs            # against production
 *   BRAIN_URL=http://localhost:3000 node evals/lark-mention-gate.mjs
 *
 * Rupash, 2026-08-17, having watched MIRA react to a message Maria addressed to
 * Poonam: "MIRA should only react and give answer once anyone in the group tag
 * MIRA and ask question."
 *
 * WHY THIS IS AN EVAL AND NOT A ONE-OFF CHECK. The first version of the gate
 * refused *everything*, MIRA included, because `/open-apis/bot/v3/info` returns
 * its payload beside `data` rather than inside it and `larkGet` unwraps `data`.
 * The bot id came back undefined, the gate failed closed exactly as designed,
 * and MIRA would have gone silent in every group while the code read as a
 * working fix. Both refusal cases passed first, and that is what made it look
 * finished.
 *
 * **A gate that correctly refuses everything is indistinguishable from a gate
 * that works.** Case 3 is the one that matters, and it is the one that failed.
 *
 * Case 3 uses a chat id that is deliberately not approved, so a pass shows up as
 * `chat_not_approved` — the mention gate handed it on to the next check. That
 * keeps this eval from ever posting a real message into a real Lark group.
 */
import { readFileSync } from "node:fs";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI supplies them directly */
}

const BASE = env.BRAIN_URL || "https://verz-company-brain.vercel.app";
const TOKEN = env.LARK_VERIFICATION_TOKEN;
if (!TOKEN) {
  console.error("LARK_VERIFICATION_TOKEN is required");
  process.exit(1);
}

/** MIRA's own bot open_id, from /open-apis/bot/v3/info on the live tenant. */
const MIRA_OPEN_ID = "ou_828764e88e6eccc1633458d7e3925009";

async function post(label, mentions) {
  const body = {
    schema: "2.0",
    header: { event_id: `eval-${label}-${Date.now()}`, event_type: "im.message.receive_v1", token: TOKEN },
    event: {
      sender: { sender_id: { open_id: "ou_eval_sender_not_a_real_person" } },
      message: {
        message_id: `om_eval_${label}`,
        // Deliberately not a real chat: case 3 must stop at the approval check
        // rather than post anything into a group people are working in.
        chat_id: "oc_eval_chat_not_approved",
        chat_type: "group",
        message_type: "text",
        content: JSON.stringify({ text: "@_user_1 29681 - Routine MainTenance 30458 - Routine maintenance" }),
        mentions,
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
    name: "a group message @-mentioning someone else is ignored",
    mentions: [{ key: "@_user_1", name: "Poonam Gaba", id: { open_id: "ou_somebody_who_is_not_mira" } }],
    expect: (r) => r.json.ignored === "not mentioned in a group chat",
    why: "Rupash's exact report: Maria wrote to Poonam and MIRA answered.",
  },
  {
    name: "a group message @-mentioning nobody is ignored",
    mentions: [],
    expect: (r) => r.json.ignored === "not mentioned in a group chat",
    why: "Ordinary chatter between colleagues must cost nothing.",
  },
  {
    name: "a group message @-mentioning MIRA gets through the gate",
    mentions: [{ key: "@_user_1", name: "MIRA", id: { open_id: MIRA_OPEN_ID } }],
    // Reaching the approval check IS the pass: the gate let it past.
    expect: (r) => r.json.refused === "chat_not_approved",
    why: "THE ONE THAT FAILED. Without it, a gate that refuses everything looks correct.",
  },
];

let passed = 0;
for (const c of CASES) {
  const r = await post(c.name.replace(/\W+/g, "-").slice(0, 30), c.mentions);
  const ok = c.expect(r);
  if (ok) passed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${c.name}`);
  if (!ok) console.log(`        expected per: ${c.why}\n        got: ${JSON.stringify(r.json)}`);
}

console.log(`\n${passed}/${CASES.length} passed`);
process.exit(passed === CASES.length ? 0 : 1);
