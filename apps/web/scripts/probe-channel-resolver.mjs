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

const {
  resolveChannel,
  larkChannelConfig,
  superAdminOpenIds,
  agentsBehind,
  refusalSubject,
} = await import("../lib/brain/channels.ts");

/**
 * `--read-only` skips the two sections that flip a status and put it back.
 *
 * Added 2026-08-24 while four sessions shared one working tree. Those two
 * sections arm a real condition on a LIVE control for about two seconds, which
 * is exactly the right way to test them and exactly the wrong thing to do
 * underneath somebody else's verification run — a paused `mira-web` is
 * indistinguishable, from another session, from a channel that broke.
 *
 * The default is unchanged, so `npm run probe:channel-resolver` still exercises
 * everything. A skipped section prints SKIPPED and is never counted as a pass:
 * a check that did not run is not a check that succeeded, the same rule that
 * makes an empty table a NOT EXERCISED result rather than a green one.
 */
const READ_ONLY = process.argv.includes("--read-only");

let failures = 0;
let skipped = 0;
const skip = (what, why) => {
  console.log(`  SKIPPED  ${what} — ${why}`);
  skipped++;
};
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
  // THIS CHECK HAD BEEN FAILING SINCE 0101 AND NOBODY HAD RUN IT.
  //
  // It used to assert `config` was EMPTY, which was right on the day 0099
  // seeded the api door: the point was that it had not been cloned from lark,
  // taking a DM policy and a threading rule that mean nothing to a machine
  // caller. Then 0101 seeded `formatting_rules` onto all three doors — and its
  // header argues for that explicitly, because all 522 api conversations had
  // been answered under those rules and dropping them would be a behaviour
  // change smuggled in under a refactor.
  //
  // So the data is right and the assertion was stale, which is the direction
  // that matters: a check restated to match reality has to be checked against
  // the reality's own stated reasons, not just made green. What 0099 actually
  // cared about is the lark POLICY keys, and those are still absent — asserted
  // by name now, so a future copy-paste of the lark row is still caught.
  const LARK_ONLY_KEYS = ["dm_policy", "reply_in_thread", "acknowledge_receipt"];
  const leaked = r.ok ? LARK_ONLY_KEYS.filter((k) => k in r.channel.config) : [];
  check(
    "and it carries no lark-only policy key (0099); formatting_rules is there on purpose (0101)",
    r.ok && leaked.length === 0,
    r.ok ? `keys: ${Object.keys(r.channel.config).join(", ") || "none"}` : ""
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
if (READ_ONLY) {
  skip("a paused channel refuses as channel_paused", "--read-only; this arms a live control");
  skip("pausing one door leaves the others open", "--read-only");
} else {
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
}

// ── 5. a paused ASSISTANT ───────────────────────────────────────────────────
let pausedAssistant = false;
if (READ_ONLY) {
  skip("a paused assistant refuses as assistant_paused", "--read-only; this arms a live control");
} else {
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

// ── 7. a door is not an agent (16.0.5.4) ────────────────────────────────────
//
// All read-only. These are the checks that would go green for the wrong reason
// if the two concepts were still one object, so each one says what it would
// look like when it fails rather than only asserting a value.
console.log("\n4. a door is not an agent (16.0.5.4)");
{
  // (a) The resolved door names its agent, read from the row rather than
  //     echoed back from the argument.
  const lark = await resolveChannel(db, "mira", "lark");
  check(
    "a resolved door carries the agent behind it",
    lark.ok && lark.channel.agentKey === "mira",
    lark.ok ? `${lark.channel.key} -> ${lark.channel.agentKey}` : lark.reason
  );
  check(
    "and the door key and the agent key are different values",
    lark.ok && lark.channel.key !== lark.channel.agentKey,
    lark.ok ? `${lark.channel.key} vs ${lark.channel.agentKey}` : ""
  );

  // (b) THE DIRECTION THAT DID NOT EXIST: door -> agents, with no agent given.
  //
  // This is the check that (a) cannot be. In (a) the agent was an ARGUMENT, so
  // a function that simply echoed it back would pass — today the row value and
  // the argument are the same string and nothing can tell them apart. Here
  // nothing is passed but the door, so resolving `mira` at all can only have
  // come from the row.
  const behind = await agentsBehind(db, "mira-lark");
  check(
    "agentsBehind resolves the agent from the DOOR alone",
    Array.isArray(behind) && behind.length === 1 && behind[0].key === "mira",
    behind === null ? "null — the lookup failed" : JSON.stringify(behind)
  );

  // (c) Absent is not the same as unreadable. A screen renders these
  //     differently and must keep being able to.
  const nobody = await agentsBehind(db, "no-such-door");
  check(
    "an unknown door is [] (nobody behind it), not null (could not tell)",
    Array.isArray(nobody) && nobody.length === 0,
    nobody === null ? "null" : JSON.stringify(nobody)
  );

  // (d) Every refusal reason lands on one side or the other. The union is what
  //     makes this total; this is what notices a new reason on the wrong side.
  const subjects = {
    channel_unknown: "door",
    channel_paused: "door",
    assistant_paused: "agent",
    assistant_retired: "agent",
  };
  const misfiled = Object.entries(subjects).filter(([r, want]) => refusalSubject(r) !== want);
  check(
    "each refusal reason is classified as a door problem or an agent problem",
    misfiled.length === 0,
    misfiled.length ? JSON.stringify(misfiled) : "4 reasons, 2 doors, 2 agents"
  );
}

// ── 8. the uniqueness `resolveChannel` assumes, and 0104 declares ───────────
console.log("\n5. one door per (agent, kind) — the assumption behind .maybeSingle()");
{
  const { data: doors, error } = await db.from("channels").select("key, assistant_key, kind");
  if (error) {
    check("could read channels", false, error.message);
  } else {
    const seen = new Map();
    for (const d of doors ?? []) {
      const pair = `${d.assistant_key}/${d.kind}`;
      seen.set(pair, [...(seen.get(pair) ?? []), d.key]);
    }
    const dupes = [...seen.entries()].filter(([, keys]) => keys.length > 1);
    check(
      "no agent has two doors of one kind",
      dupes.length === 0,
      dupes.length ? JSON.stringify(dupes) : `${seen.size} distinct (agent, kind) pairs`
    );

    // WHAT A DUPLICATE WOULD ACTUALLY DO, shown rather than asserted, and
    // reproduced without writing a row: filtering on `assistant_key` alone
    // matches all three doors, which is the same non-unique shape.
    const { data: multi, error: multiErr } = await db
      .from("channels")
      .select("key, kind, name, status, config, assistant_key, assistants(status)")
      .eq("assistant_key", "mira")
      .maybeSingle();
    check(
      "a non-unique filter comes back as an ERROR with a null body, not as a row",
      multi === null && multiErr?.code === "PGRST116",
      multiErr ? `${multiErr.code}: ${multiErr.details ?? multiErr.message}` : "no error!"
    );
    console.log(
      "        That error is the branch resolveChannel ALLOWS THROUGH, with an\n" +
      "        empty config — losing formatting_rules and the DM policy in\n" +
      "        silence. 0104 makes the pair a unique index so the duplicate\n" +
      "        fails on insert instead."
    );
  }
}

// ── 9. the ledger records the agent, not only the door (16.0.2 / 16.0.5.4) ──
//
// The item's other half, answered from rows rather than from a column name.
// **An empty table here is NOT a pass** — it means this was never exercised,
// and reporting that as green is the failure this whole section exists about.
console.log("\n6. the ledger records the agent as well as the door");
{
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const { data: recent, error } = await db
    .from("ai_conversations")
    .select("id, assistant_key, channel_key")
    .gte("created_at", since);

  if (error) {
    check("could read the ledger", false, error.message);
  } else if (!recent?.length) {
    skip(
      "recent turns carry an agent",
      "NOT EXERCISED — no conversations in the last 2 days, so this proves nothing"
    );
  } else {
    const withAgent = recent.filter((r) => r.assistant_key).length;
    const withDoor = recent.filter((r) => r.channel_key).length;
    check(
      "every recent turn names the agent that answered",
      withAgent === recent.length,
      `${withAgent}/${recent.length} carry an agent`
    );
    check(
      "and still names the door it came in by",
      withDoor === recent.length,
      `${withDoor}/${recent.length} carry a door`
    );
    const doors = new Set((await db.from("channels").select("key")).data?.map((c) => c.key));
    const strays = recent.filter((r) => r.channel_key && !doors.has(r.channel_key));
    check(
      "and no turn names a door that is not a row",
      strays.length === 0,
      strays.length ? [...new Set(strays.map((s) => s.channel_key))].join(", ") : `${doors.size} doors`
    );
  }
}

console.log(
  failures === 0 ? "\nAll checks passed." : `\n${failures} FAILED`
);
if (skipped) {
  console.log(
    `${skipped} check(s) SKIPPED and NOT counted as passing. ` +
      (READ_ONLY ? "Re-run without --read-only to exercise them." : "")
  );
}
process.exit(failures === 0 ? 0 : 1);
