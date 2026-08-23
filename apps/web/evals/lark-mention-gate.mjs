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

/**
 * MIRA's own bot open_id, resolved from the SAME endpoint the gate reads.
 *
 * This used to be a hardcoded string, captured from the live tenant when the
 * gate was built. It went stale when the Lark app changed — the tenant now
 * answers with a different id, for an app named "MIRA 2.0" — and case 3 began
 * failing, which reads exactly like MIRA having gone silent in every group.
 * She had not. The fixture was mentioning a bot that is not this tenant's bot,
 * and the gate did precisely what it should.
 *
 * Two sources of truth for "who is MIRA" is the same failure as two copies of
 * "what date is correct". So it asks.
 */
async function resolveBotOpenId() {
  const appId = env.LARK_APP_ID;
  const appSecret = env.LARK_APP_SECRET;
  if (!appId || !appSecret) {
    console.error("LARK_APP_ID and LARK_APP_SECRET are required — the bot's own open_id is read live.");
    process.exit(1);
  }

  const tokenRes = await fetch(
    "https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    }
  ).then((r) => r.json());
  if (tokenRes.code !== 0) {
    console.error("could not mint a tenant token: " + JSON.stringify(tokenRes));
    process.exit(1);
  }

  // NOTE: /open-apis/bot/v3/info answers {code, msg, bot:{…}} with NO `data`
  // wrapper — the trap that once made the gate refuse everything, including
  // MIRA herself. Read `bot`, not `data.bot`.
  const info = await fetch("https://open.larksuite.com/open-apis/bot/v3/info", {
    headers: { authorization: `Bearer ${tokenRes.tenant_access_token}` },
  }).then((r) => r.json());

  const openId = info?.bot?.open_id;
  if (!openId) {
    console.error("bot/v3/info returned no open_id: " + JSON.stringify(info));
    process.exit(1);
  }
  console.log(`  bot: ${info.bot.app_name ?? "(unnamed)"} · ${appId} · ${openId}`);
  return openId;
}

const MIRA_OPEN_ID = await resolveBotOpenId();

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
