#!/usr/bin/env node
/**
 * 15.2.1 — prove the channel resolver refuses for the right reasons.
 *
 * Run via `npm run probe:channel-resolver` from apps/web.
 *
 * THE PAUSE TESTS WRITE. They flip `channels.status` and `assistants.status`
 * and put them back in a `finally`. Each is a two-second window on a control
 * that the answering path reads, so:
 *
 *   - a failed restore is reported loudly and the exit code is non-zero
 *   - the restore re-reads to confirm, rather than trusting the update
 *
 * Same shape as `probe-provider-guard.mjs`: arm the real condition, observe,
 * disarm, verify the disarm.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(".env.local", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;

const url = env.NEXT_PUBLIC_SUPABASE_URL;
if (url.match(/https:\/\/([a-z]+)\./)?.[1] !== "jevlmkmfchxuwpuehmgy") {
  console.error("REFUSING: not the v2 project");
  process.exit(2);
}
const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { resolveChannel, larkChannelConfig, superAdminOpenIds } = await import("../lib/brain/channels.ts");

let failures = 0;
const check = (what, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

console.log("\nchannel resolver (15.2.1)\n");

// ── 1. the three real doors ─────────────────────────────────────────────────
console.log("1. every live kind resolves");
for (const kind of ["lark", "web", "api"]) {
  const r = await resolveChannel(db, "mira", kind);
  check(`${kind} -> a channel`, r.ok, r.ok ? r.channel.key : r.reason);
}

// ── 2. the api row, which did not exist before 0099 ─────────────────────────
{
  const r = await resolveChannel(db, "mira", "api");
  check(
    "the api door is a real row now (0099)",
    r.ok && r.channel.key === "mira-api",
    r.ok ? r.channel.key : r.reason
  );
  check(
    "and its config is empty, not copied from lark",
    r.ok && Object.keys(r.channel.config).length === 0,
    r.ok ? JSON.stringify(r.channel.config) : ""
  );
}

// ── 3. an assistant that does not exist ─────────────────────────────────────
console.log("\n2. refusals carry distinct reasons");
{
  const r = await resolveChannel(db, "no-such-assistant", "api");
  check("an unknown assistant refuses as channel_unknown", !r.ok && r.reason === "channel_unknown",
    r.ok ? "resolved!" : r.reason);
}

// ── 4. a paused CHANNEL ─────────────────────────────────────────────────────
let pausedChannel = false;
try {
  await db.from("channels").update({ status: "paused" }).eq("key", "mira-web");
  pausedChannel = true;
  const r = await resolveChannel(db, "mira", "web");
  check("a paused channel refuses as channel_paused", !r.ok && r.reason === "channel_paused",
    r.ok ? "resolved anyway!" : r.reason);

  // The OTHER doors must be unaffected — a per-channel switch that took the
  // whole assistant down would be a much worse bug than the one being fixed.
  const other = await resolveChannel(db, "mira", "lark");
  check("pausing one door leaves the others open", other.ok, other.ok ? other.channel.key : other.reason);
} finally {
  if (pausedChannel) {
    await db.from("channels").update({ status: "active" }).eq("key", "mira-web");
    const { data } = await db.from("channels").select("status").eq("key", "mira-web").maybeSingle();
    if (data?.status !== "active") {
      console.error("\n!! RESTORE FAILED — set channels.mira-web back to active by hand");
      failures++;
    }
  }
}

// ── 5. a paused ASSISTANT ───────────────────────────────────────────────────
let pausedAssistant = false;
try {
  await db.from("assistants").update({ status: "paused" }).eq("key", "mira");
  pausedAssistant = true;
  const r = await resolveChannel(db, "mira", "lark");
  check(
    "a paused assistant refuses as assistant_paused, not channel_paused",
    !r.ok && r.reason === "assistant_paused",
    r.ok ? "resolved anyway!" : r.reason
  );
} finally {
  if (pausedAssistant) {
    await db.from("assistants").update({ status: "active" }).eq("key", "mira");
    const { data } = await db.from("assistants").select("status").eq("key", "mira").maybeSingle();
    if (data?.status !== "active") {
      console.error("\n!! RESTORE FAILED — set assistants.mira back to active by hand");
      failures++;
    } else {
      console.log("\ncleanup: channel and assistant statuses restored, confirmed by re-reading.");
    }
  }
}


// ── 6. the three config keys (15.2.2) ───────────────────────────────────────
console.log("\n3. the three seeded config keys have readers");
{
  // The defaults must reproduce YESTERDAY'S behaviour, not the "safest" one.
  // A channel row with no config has to behave exactly as it did, or this is a
  // behaviour change wearing a refactor's clothes.
  const empty = larkChannelConfig({});
  check("no config -> the pre-15.2.2 behaviour",
    empty.dmPolicy === "allowlist" && empty.replyInThread === true && empty.acknowledgeReceipt === true,
    JSON.stringify(empty));

  // Explicit false must be honoured; only an ABSENT key falls back.
  const off = larkChannelConfig({ reply_in_thread: false, acknowledge_receipt: false });
  check("explicit false is honoured, not treated as absent",
    off.replyInThread === false && off.acknowledgeReceipt === false,
    JSON.stringify(off));

  // An unrecognised policy must not silently become "open".
  const nonsense = larkChannelConfig({ dm_policy: "everyone_please" });
  check("an unknown dm_policy falls back to allowlist, never to open",
    nonsense.dmPolicy === "allowlist", nonsense.dmPolicy);

  const live = await resolveChannel(db, "mira", "lark");
  const cfg = larkChannelConfig(live.ok ? live.channel.config : {});
  check("the live mira-lark row reads as super_admin_only",
    cfg.dmPolicy === "super_admin_only", cfg.dmPolicy);

  // THE ONE THAT MATTERS: switching from the hand-maintained env var to a
  // resolved lookup must not change who can DM. If these ever diverge, this
  // check is the thing that says so before somebody is locked out.
  const resolved = await superAdminOpenIds(db);
  const fromEnv = (process.env.MIRA_DM_ALLOWED_OPEN_IDS ?? "")
    .split(",").map((x) => x.trim()).filter(Boolean);
  const same =
    resolved.length === fromEnv.length && resolved.every((id) => fromEnv.includes(id));
  check(
    "super_admin_only resolves EXACTLY what the env allowlist holds",
    same,
    same ? `${resolved.length} id(s), identical` : `resolved [${resolved}] vs env [${fromEnv}]`
  );
  if (!same) {
    console.log(
      "        Not necessarily a bug — it means the two have diverged, which is\n" +
      "        the whole reason for resolving instead of hand-maintaining. But\n" +
      "        somebody should look before this ships."
    );
  }
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
