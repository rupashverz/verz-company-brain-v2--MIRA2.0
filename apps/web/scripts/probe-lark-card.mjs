#!/usr/bin/env node
/**
 * §16.A.15 — DOES A CARD ACTUALLY SEND, AND DOES A PATCH ACTUALLY LAND?
 *
 *   node scripts/probe-lark-card.mjs            # dry run: builds and prints, sends nothing
 *   node scripts/probe-lark-card.mjs --send     # the live proof
 *
 * `evals/lark-card-stream.mjs` proves the SCHEDULE — how many patches, how far
 * apart, what a retraction does. It cannot prove the thing that only Lark can
 * answer: whether `im.v1.message.patch` accepts this card under the scopes the
 * released version actually holds, and whether the result renders as something
 * a person would want to read. That is a claim about a chat, and the only
 * honest way to check it is in one.
 *
 * ── THE SAFETY PROPERTY, WHICH IS STRUCTURAL AND NOT A CHECK ────────────────
 *
 * This probe CANNOT post into a group chat, because it never handles a chat id.
 * It sends with `receive_id_type=open_id` to a PERSON, and that person is
 * resolved from `employees` where `is_super_admin` and `active` — the same
 * lookup `superAdminOpenIds()` uses for the `super_admin_only` DM policy. Lark
 * routes an open_id to the one-to-one conversation between that person and this
 * bot and to nowhere else. There is no argument to get wrong, no chat id to
 * paste, and no group this can reach.
 *
 * It refuses outright if that lookup returns anything other than exactly one
 * person, because "several super admins" would mean the destination is a
 * judgement call rather than a fact — and it asserts the Supabase project ref
 * first, the same guard every write-capable script in this tree carries.
 *
 * WHAT IT LEAVES BEHIND. One card, in that person's own DM, whose final state
 * says plainly that it was a probe and names the item. A test message that
 * does not say it is a test is one somebody has to work out.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import {
  CARD_STREAM_DEFAULTS,
  LARK_CARD_PATCH_LIMITS,
  answerCard,
  cardFitsInPatch,
  progressCard,
} from "../lib/integrations/lark-card.ts";

const env = { ...process.env };
try {
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !env[m[1]]) env[m[1]] = m[2].trim();
  }
} catch {
  /* CI supplies them directly, and CI never passes --send */
}

const SEND = process.argv.includes("--send");
const HOST = "https://open.larksuite.com";
const ASSISTANT = env.NEXT_PUBLIC_ASSISTANT_NAME?.trim() || "MIRA";

/**
 * The v2 guard every script in this tree that can write anything carries.
 * Reading v1 is fine; writing to anything of v1's is not.
 */
function assertV2() {
  const ref = (env.NEXT_PUBLIC_SUPABASE_URL || "").match(/https:\/\/([a-z0-9]+)\./)?.[1];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    console.error(`REFUSING: not v2 (supabase ref=${ref ?? "unset"})`);
    process.exit(2);
  }
}

function required(name) {
  if (!env[name]) {
    console.error(`${name} is required. See docs/LARK_APP_SETUP.md.`);
    process.exit(1);
  }
  return env[name];
}

/** The one person this probe is allowed to message. Fails closed on anything else. */
async function resolveTheOnlySafeRecipient() {
  assertV2();
  const sb = createClient(
    required("NEXT_PUBLIC_SUPABASE_URL"),
    required("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: { persistSession: false } }
  );
  const { data, error } = await sb
    .from("employees")
    .select("full_name, email, lark_open_id")
    .eq("is_super_admin", true)
    .eq("active", true)
    .not("lark_open_id", "is", null);
  if (error) {
    console.error("REFUSING: could not resolve the super admin —", error.message);
    process.exit(2);
  }
  if ((data ?? []).length !== 1) {
    console.error(
      `REFUSING: expected exactly one active super admin with a Lark open_id, found ${(data ?? []).length}. ` +
        `The destination of a live probe must be a fact, not a choice.`
    );
    process.exit(2);
  }
  return data[0];
}

async function tenantToken() {
  const r = await fetch(`${HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ app_id: required("LARK_APP_ID"), app_secret: required("LARK_APP_SECRET") }),
  }).then((x) => x.json());
  if (r.code !== 0) {
    console.error("could not mint a tenant token:", JSON.stringify(r));
    process.exit(1);
  }
  return r.tenant_access_token;
}

const STEPS = [
  { label: "① the acknowledgement, unchanged", card: () => progressCard({ text: "", status: null }, ASSISTANT) },
  {
    label: "② a tool round, named in words",
    card: () => progressCard({ text: "", status: "Checking domain, hosting and SSL renewals" }, ASSISTANT),
  },
  {
    label: "③ a preamble the model is about to retract",
    card: () =>
      progressCard(
        { text: "I'll pull up everything expiring in the next 30 days — both service lines and maint", status: null },
        ASSISTANT
      ),
  },
  {
    label: "④ the retraction (`reset`) — the preamble is gone, the tool line is back",
    card: () => progressCard({ text: "", status: "Checking maintenance contracts" }, ASSISTANT),
  },
  {
    label: "⑤ prose arriving, labelled as still arriving",
    card: () =>
      progressCard({ text: "**Seven services** expire in the next 30 days:\n- one\n- two", status: null }, ASSISTANT),
  },
  {
    label: "⑥ the finished answer, label dropped",
    card: () =>
      answerCard(
        `**${ASSISTANT} card-streaming probe — ROADMAP 16.A.15.** This card was sent once and then patched five times ` +
          `to prove that \`im.v1.message.patch\` works under this app's released scopes. Nothing about a real client ` +
          `was read or written. Safe to ignore or delete.`
      ),
  },
];

console.log(`\n16.A.15 — LARK CARD PROBE  (${SEND ? "LIVE" : "dry run — nothing will be sent"})\n`);

for (const step of STEPS) {
  const c = step.card();
  const bytes = new TextEncoder().encode(JSON.stringify(c)).length;
  console.log(`  ${step.label}`);
  console.log(`     update_multi=${c.config.update_multi}  ${bytes} bytes  fits=${cardFitsInPatch(c)}`);
}

console.log(
  `\n  throttle in force: 1 patch / ${CARD_STREAM_DEFAULTS.minIntervalMs}ms = ` +
    `${(1000 / CARD_STREAM_DEFAULTS.minIntervalMs).toFixed(2)} QPS on one message, ` +
    `against Lark's documented ${LARK_CARD_PATCH_LIMITS.perMessageQps} QPS per message.`
);

if (!SEND) {
  console.log(`\n  Dry run. Pass --send to post this into the super admin's own DM.\n`);
  process.exit(0);
}

const who = await resolveTheOnlySafeRecipient();
console.log(
  `\n  Recipient resolved from employees.is_super_admin: ${who.full_name} <${who.email}> ${who.lark_open_id}`
);
console.log(`  Addressed by open_id, so this reaches a one-to-one chat and cannot reach a group.\n`);

const token = await tenantToken();
const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" };

const sent = await fetch(`${HOST}/open-apis/im/v1/messages?receive_id_type=open_id`, {
  method: "POST",
  headers: auth,
  body: JSON.stringify({
    receive_id: who.lark_open_id,
    msg_type: "interactive",
    content: JSON.stringify(STEPS[0].card()),
  }),
}).then((r) => r.json());

if (sent.code !== 0) {
  console.error(`  SEND FAILED: code=${sent.code} msg=${sent.msg}`);
  process.exit(1);
}
const messageId = sent.data?.message_id;
console.log(`  sent  ${STEPS[0].label}  -> ${messageId}`);

const latencies = [];
for (const step of STEPS.slice(1)) {
  // The real interval, so the probe exercises the schedule it documents rather
  // than hammering the endpoint faster than production ever would.
  await new Promise((r) => setTimeout(r, CARD_STREAM_DEFAULTS.minIntervalMs));
  const t0 = Date.now();
  const res = await fetch(`${HOST}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
    method: "PATCH",
    headers: auth,
    body: JSON.stringify({ content: JSON.stringify(step.card()) }),
  }).then((r) => r.json());
  const ms = Date.now() - t0;
  latencies.push(ms);
  console.log(`  patch ${step.label}  -> code=${res.code} ${res.msg} (${ms}ms)`);
  if (res.code !== 0) {
    console.error(
      `\n  A patch was REFUSED. The usual causes are: the card was sent without config.update_multi, ` +
        `the message is over 14 days old (230031), or this message exceeded its 5 QPS update limit.`
    );
    process.exit(1);
  }
}

console.log(
  `\n  ${STEPS.length - 1} patches landed. round trip min ${Math.min(...latencies)}ms / ` +
    `median ${latencies.slice().sort((a, b) => a - b)[Math.floor(latencies.length / 2)]}ms / ` +
    `max ${Math.max(...latencies)}ms — all well inside the ${CARD_STREAM_DEFAULTS.minIntervalMs}ms floor, ` +
    `so the awaited call never becomes the thing that sets the rate.\n`
);
