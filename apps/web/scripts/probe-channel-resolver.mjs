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
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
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
  resolveDoor,
  larkChannelConfig,
  superAdminOpenIds,
  agentsBehind,
  refusalSubject,
} = await import("../lib/brain/channels.ts");

// 16.D.4's own section (7, below) reuses the REAL decision function rather
// than reimplementing "what counts as allowed" a second time — the same rule
// department-gate-probe.mjs and pm-scope-probe.mjs both follow.
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const REPO = path.resolve(WEB, "..", "..");
const MIGRATION_0138 = path.join(REPO, "supabase", "migrations", "0138_employee_channel_identities.sql");
const MIGRATION_0147 = path.join(REPO, "supabase", "migrations", "0147_router_bound_channels.sql");

// Hoisted out of section 7 (16.D.4) so section 8 (16.F.1) can share it rather
// than carry a second copy that could drift — the exact shape CLAUDE.md's
// "ONE IMPLEMENTATION OF 'WHAT DATE IS CORRECT', TWO CALLERS" warns against.
// Both sections need a direct Postgres connection because both prove a
// migration that this lane never applies via `supabase db push` — the wave
// boundary is a different session's job — so PostgREST alone cannot exercise
// either one; DDL against the live schema, tried and rolled back, is the only
// way to prove it before that push happens.
const REF = url.match(/https:\/\/([a-z]+)\./)[1];

function loadPg() {
  for (const anchor of [path.join(REPO, ".tmp-clone", "package.json"), path.join(WEB, "package.json")]) {
    try {
      return createRequire(anchor)("pg");
    } catch {
      /* next anchor */
    }
  }
  return null;
}

async function directClient() {
  const pg = loadPg();
  if (!pg || !env.SUPABASE_DB_PASSWORD) return null;
  const connUrl =
    `postgresql://postgres.${REF}:${encodeURIComponent(env.SUPABASE_DB_PASSWORD)}` +
    `@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`;
  const c = new pg.Client({ connectionString: connUrl, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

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
// resolveDoor, not resolveChannel(db,"mira",kind) -- 16.F.17 (2026-08-26)
// flipped mira-lark to routing, so a "mira" filter no longer finds it and
// this loop's own point (every real kind resolves to SOMETHING) is what
// resolveDoor proves regardless of which doors are bound today.
for (const kind of ["lark", "web", "api"]) {
  const r = await resolveDoor(db, kind, { defaultAgentKey: "mira" });
  check(`${kind} -> a channel`, r.ok, r.ok ? r.door.key : r.reason);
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
    // "api", not "lark" -- 16.F.17 (2026-08-26) flipped mira-lark to routing,
    // so resolveChannel("mira","lark") now correctly refuses regardless of
    // mira-web's pause state, which would fail this check for the WRONG
    // reason. The point here is "some OTHER bound door still resolves",
    // and mira-api is still straightforwardly bound.
    const other = await resolveChannel(db, "mira", "api");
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
    // "api", not "lark" -- resolveChannel("mira","lark") now refuses as
    // channel_unknown regardless of mira's own pause state (16.F.17,
    // 2026-08-26), which would report the WRONG refusal reason for what
    // this check actually tests: that pausing the AGENT, not a channel,
    // is what a bound door surfaces. mira-api stays bound.
    const r = await resolveChannel(db, "mira", "api");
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

  // resolveChannel(db,"mira","lark"), not resolveDoor -- 16.F.17 (2026-08-26)
  // flipped mira-lark to routing, so this deliberately reproduces the exact
  // failure that finding cost the real Lark webhook: resolveChannel now
  // correctly REFUSES here (nothing is bound to "mira" on this kind any
  // more), which degrades silently to an EMPTY config unless the caller
  // moves to resolveDoor -- exactly what app/api/integrations/lark/webhook/
  // route.ts's two calls were changed to do the same day. This probe checks
  // the config through the CORRECTED path.
  const live = await resolveDoor(db, "lark", { defaultAgentKey: "mira" });
  const cfg = larkChannelConfig(live.ok ? live.door.config : {});
  check("the live mira-lark row reads as super_admin_only, via resolveDoor (resolveChannel would now silently lose it)",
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
  //     echoed back from the argument. "api", not "lark" -- 16.F.17
  //     (2026-08-26) flipped mira-lark to routing, and this check's own
  //     point (a bound door's key and its agent's key are different
  //     values) is about ANY bound door, not specifically lark.
  const apiDoor = await resolveChannel(db, "mira", "api");
  check(
    "a resolved door carries the agent behind it",
    apiDoor.ok && apiDoor.channel.agentKey === "mira",
    apiDoor.ok ? `${apiDoor.channel.key} -> ${apiDoor.channel.agentKey}` : apiDoor.reason
  );
  check(
    "and the door key and the agent key are different values",
    apiDoor.ok && apiDoor.channel.key !== apiDoor.channel.agentKey,
    apiDoor.ok ? `${apiDoor.channel.key} vs ${apiDoor.channel.agentKey}` : ""
  );

  // (b) THE DIRECTION THAT DID NOT EXIST: door -> agents, with no agent given.
  //
  // This is the check that (a) cannot be. In (a) the agent was an ARGUMENT, so
  // a function that simply echoed it back would pass — today the row value and
  // the argument are the same string and nothing can tell them apart. Here
  // nothing is passed but the door, so resolving `mira` at all can only have
  // come from the row.
  // 16.F.17 (2026-08-26) flipped mira-lark to routing, which is exactly the
  // "display gap, not a crash" 0147's own header named and accepted: this
  // function reports [] for a routing door -- "nobody BOUND behind this
  // door" -- so mira's own /admin/assistants card no longer lists mira-lark
  // among its doors, even though mira still answers there by default. Named
  // here rather than silently made to pass, matching how it was named then.
  const behind = await agentsBehind(db, "mira-lark");
  check(
    "agentsBehind resolves [] for mira-lark now it routes -- 0147's own named, accepted display gap, now live rather than hypothetical",
    Array.isArray(behind) && behind.length === 0,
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
  //     channel_unroutable added -- 16.F.15.2 (2026-08-26) introduced it and
  //     this probe was not updated the same day, so the "total" claim was
  //     quietly one reason short until now.
  const subjects = {
    channel_unknown: "door",
    channel_paused: "door",
    channel_unroutable: "door",
    assistant_paused: "agent",
    assistant_retired: "agent",
  };
  const misfiled = Object.entries(subjects).filter(([r, want]) => refusalSubject(r) !== want);
  check(
    "each refusal reason is classified as a door problem or an agent problem",
    misfiled.length === 0,
    misfiled.length ? JSON.stringify(misfiled) : "5 reasons, 3 doors, 2 agents"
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
      "        That error USED TO BE the branch resolveChannel allowed through,\n" +
      "        with an empty config — losing formatting_rules and the DM policy\n" +
      "        in silence. 0104 made the pair a unique index so a duplicate\n" +
      "        fails on insert instead.\n" +
      "        CORRECTED 16.F.15.2 (2026-08-26): resolveChannel no longer calls\n" +
      "        .maybeSingle() at all. It delegates to resolveDoor(), which asks\n" +
      "        for a LIST of the doors of one KIND — so several rows is an\n" +
      "        ordinary result its preference order decides between, and only a\n" +
      "        genuine read failure reaches the fabricate-and-allow branch. The\n" +
      "        shape above is still worth reproducing (it is what any\n" +
      "        .maybeSingle() over a non-unique filter does), but this file must\n" +
      "        not keep claiming resolveChannel is one of them."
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

// ── 10. per-channel identity (16.D.4) — migration 0138, proved inside a
// transaction that is rolled back. Schema DDL cannot be tested by flipping a
// status column back the way sections 4-5 do, so this borrows the OTHER
// shape this repo already established for exactly that case —
// department-gate-probe.mjs's own "apply the migration verbatim, check it,
// roll back, re-verify nothing was written" — rather than inventing a third
// way to prove a migration live.
console.log("\n7. per-channel identity (16.D.4) — employee x channel_kind x external_id");
{
  const direct = await directClient();
  if (!direct) {
    skip(
      "per-channel identity (16.D.4)",
      "no direct Postgres client reachable (`pg` under .tmp-clone, plus SUPABASE_DB_PASSWORD in .env.local)"
    );
  } else {
    const rows = async (sql, params) => (await direct.query(sql, params)).rows;
    const one = async (sql, params) => (await rows(sql, params))[0];
    const resolveVia = async (larkOpenId) => {
      const { ctx } = await one(`select resolve_access_context($1, null, 'mira', 'mira-lark') as ctx`, [larkOpenId]);
      return resolveIdentityFromContext(ctx, { assistantKey: "mira" });
    };

    let rolledBack = false;
    let victim = null;

    // Captured before anything runs, and compared after rollback below: 0138
    // may already be permanently applied by the time this probe runs (it is,
    // once the wave that built it lands) — "the table still exists after
    // rollback" is then the CORRECT outcome, not a leak from this probe's own
    // transaction. Hardcoding absence is exactly the premise-expires shape
    // this session has already had to fix twice in sibling probes.
    const { error: preTableErr } = await db.from("employee_channel_identities").select("id").limit(1);
    const tablePreexisted = !preTableErr;

    try {
      // -----------------------------------------------------------------
      // a. BEFORE 0138 — every active employee's real resolution, read over
      //    the direct connection while it still holds today's live schema
      //    (begin has not been called yet).
      // -----------------------------------------------------------------
      const active = await rows(
        `select id, full_name, lark_open_id from employees where active and lark_open_id is not null order by full_name`
      );
      const before = new Map();
      for (const e of active) before.set(e.id, await resolveVia(e.lark_open_id));
      check(`resolved ${before.size} active employee(s) via today's live function, before 0138`, before.size > 0);

      // -----------------------------------------------------------------
      // b. apply 0138 verbatim, inside a transaction that will be rolled back
      // -----------------------------------------------------------------
      await direct.query("begin");
      await direct.query(readFileSync(MIGRATION_0138, "utf8"));
      check(
        "supabase/migrations/0138_employee_channel_identities.sql executes, including its own self-check do-block",
        true,
        "run verbatim, not a copy of its SQL"
      );

      // -----------------------------------------------------------------
      // c. structural checks
      // -----------------------------------------------------------------
      const [{ proacl }] = await rows(
        `select coalesce(proacl::text,'(default)') proacl from pg_proc where proname='employee_by_channel_identity'`
      );
      check(
        "employee_by_channel_identity: anon and authenticated cannot execute it",
        !/(^|,)anon=/.test(proacl) && !/(^|,)authenticated=/.test(proacl),
        proacl
      );

      const [{ relrowsecurity }] = await rows(
        `select relrowsecurity from pg_class where relname = 'employee_channel_identities'`
      );
      check("employee_channel_identities has RLS enabled", relrowsecurity === true);

      const [{ n: backfilled }] = await rows(
        `select count(*)::int n from employee_channel_identities where channel_kind = 'lark'`
      );
      check(`backfill created ${backfilled} row(s), matching the live measurement (126)`, backfilled === active.length + (
        // active-with-id was the base of "active"; the backfill also covers
        // inactive/former employees who still carry a lark_open_id, so this
        // compares against the true total rather than only the active subset.
        (await rows(`select count(*)::int n from employees where lark_open_id is not null and not active`))[0].n
      ));

      // Uniqueness, proven by attempted violation rather than trusted from the
      // DDL text — department-gate-probe.mjs's own discipline for
      // assistants.department_key's NOT NULL, applied to two UNIQUE
      // constraints and one CHECK constraint here.
      const [sample] = await rows(`select employee_id, channel_kind, external_id from employee_channel_identities limit 1`);
      if (sample) {
        await direct.query("savepoint s_dupe_kind");
        let dupeKindRefused = null;
        try {
          await direct.query(
            `insert into employee_channel_identities (employee_id, channel_kind, external_id) values ($1, $2, 'probe-duplicate-kind')`,
            [sample.employee_id, sample.channel_kind]
          );
        } catch (e) {
          dupeKindRefused = String(e.message ?? e);
        }
        check(
          "a second external_id for the same (employee, channel_kind) is refused, specifically by employee_channel_identities_one_id_per_kind",
          dupeKindRefused !== null && /one_id_per_kind/.test(dupeKindRefused),
          dupeKindRefused ?? "(insert succeeded, which is the defect)"
        );
        await direct.query("rollback to savepoint s_dupe_kind");

        const [other] = await rows(`select id from employees where id <> $1 limit 1`, [sample.employee_id]);
        if (other) {
          await direct.query("savepoint s_dupe_owner");
          let dupeOwnerRefused = null;
          try {
            // Every employee already has their OWN 'lark' row after the
            // backfill, so inserting a second row for `other` would trip
            // one_id_per_kind (their own existing row) before ever reaching
            // one_owner_per_id — the confound this savepoint exists to
            // remove, so this test proves the constraint it names rather
            // than a different one that happens to fire first.
            await direct.query(
              `delete from employee_channel_identities where employee_id = $1 and channel_kind = $2`,
              [other.id, sample.channel_kind]
            );
            await direct.query(
              `insert into employee_channel_identities (employee_id, channel_kind, external_id) values ($1, $2, $3)`,
              [other.id, sample.channel_kind, sample.external_id]
            );
          } catch (e) {
            dupeOwnerRefused = String(e.message ?? e);
          }
          check(
            "a second employee claiming the same (channel_kind, external_id) is refused, specifically by employee_channel_identities_one_owner_per_id",
            dupeOwnerRefused !== null && /one_owner_per_id/.test(dupeOwnerRefused),
            dupeOwnerRefused ?? "(insert succeeded, which is the defect)"
          );
          await direct.query("rollback to savepoint s_dupe_owner");
        } else {
          skip("a second employee claiming the same external_id is refused", "fewer than 2 employees exist");
        }

        await direct.query("savepoint s_bad_kind");
        let badKindRefused = null;
        try {
          await direct.query(
            `insert into employee_channel_identities (employee_id, channel_kind, external_id) values ($1, 'slack', 'probe-future-kind')`,
            [sample.employee_id]
          );
        } catch (e) {
          badKindRefused = String(e.message ?? e);
        }
        check(
          "an unrecognised channel_kind ('slack') is refused TODAY by the CHECK constraint, not by convention — a real kind is an ADD CONSTRAINT away, not a redesign",
          badKindRefused !== null && /violates check constraint/i.test(badKindRefused),
          badKindRefused ?? "(insert succeeded, which is the defect)"
        );
        await direct.query("rollback to savepoint s_bad_kind");
      } else {
        skip("uniqueness and channel_kind constraints, proven by attempted violation", "the backfill produced 0 rows");
      }

      // -----------------------------------------------------------------
      // d. BEHAVIOUR-PRESERVING — every employee resolved before 0138 still
      //    resolves identically after, over the SAME connection now running
      //    the migrated function.
      // -----------------------------------------------------------------
      let regressions = 0;
      for (const e of active) {
        const afterIdentity = await resolveVia(e.lark_open_id);
        const beforeIdentity = before.get(e.id);
        if (afterIdentity.allowed !== beforeIdentity.allowed || afterIdentity.employee?.id !== beforeIdentity.employee?.id) {
          regressions++;
          if (regressions <= 5) {
            console.log(`    FAIL  ${e.full_name} — before allowed=${beforeIdentity.allowed}, after allowed=${afterIdentity.allowed}`);
          }
        }
      }
      check(`all ${active.length} active employee(s) resolve identically before and after 0138`, regressions === 0, regressions ? `${regressions} regressed` : "");

      // -----------------------------------------------------------------
      // e. THE NEW BEHAVIOUR: a real employee whose COLUMN is blanked but
      //    whose TABLE row still holds the value must still resolve. The
      //    migration header names the reason this matters: the admin
      //    console's people route can set employees.lark_open_id directly,
      //    outside this lane's file ownership, so the two are not guaranteed
      //    to always agree — this is the exact scenario 0138 exists to
      //    survive, constructed rather than waited for.
      // -----------------------------------------------------------------
      if (!active.length) {
        skip("resolution survives the column going stale while the table stays current", "no active employee carries a lark_open_id");
      } else {
        victim = active[0];
        const beforeBlank = await resolveVia(victim.lark_open_id);
        check(`${victim.full_name} resolves before the column is blanked`, beforeBlank.allowed === true);

        await direct.query("savepoint s_blank_column");
        await direct.query(`update employees set lark_open_id = null where id = $1`, [victim.id]);
        const afterBlank = await resolveVia(victim.lark_open_id);
        check(
          `…and STILL resolves with the column blanked, via employee_channel_identities alone`,
          afterBlank.allowed === true && afterBlank.employee?.id === victim.id,
          `allowed=${afterBlank.allowed} employee=${afterBlank.employee?.full_name ?? "none"}`
        );
        await direct.query("rollback to savepoint s_blank_column");

        const restored = await resolveVia(victim.lark_open_id);
        check(`…and resolves normally again once the savepoint is rolled back`, restored.allowed === true);
      }
      console.log("");
    } finally {
      await direct.query("rollback").catch(() => {});
      rolledBack = true;
    }

    // -----------------------------------------------------------------
    // f. nothing was written — re-verified through PostgREST, a genuinely
    //    separate connection that could not see the transaction even if it
    //    had not been rolled back.
    // -----------------------------------------------------------------
    const { error: tableErr } = await db.from("employee_channel_identities").select("id").limit(1);
    const tableExistsNow = !tableErr;
    check(
      "employee_channel_identities' existence is unchanged by this run (present iff it was already present)",
      rolledBack && tableExistsNow === tablePreexisted,
      `preexisted=${tablePreexisted} now=${tableExistsNow}${tableErr ? ` (${tableErr.code}: ${tableErr.message})` : ""}`
    );
    if (victim) {
      const { data: restoredRow, error: empErr } = await db.from("employees").select("lark_open_id").eq("id", victim.id).maybeSingle();
      check(
        `${victim.full_name}'s lark_open_id is unchanged via PostgREST (the blank-column probe left no trace)`,
        !empErr && restoredRow?.lark_open_id === victim.lark_open_id,
        empErr ? empErr.message : restoredRow?.lark_open_id
      );
    }

    await direct.end();
  }
}

// ── 11. router-bound channels (16.F.1) — migration 0147, proved inside a
// transaction that is rolled back. Same reason as section 10, restated
// because it is easy to forget: this lane never runs `supabase db push`
// (another session applies migrations at the wave boundary), so
// `channels.assistant_key` is still NOT NULL on the live database while this
// probe runs. PostgREST alone cannot exercise a schema change that has not
// been applied yet, so this borrows section 10's own shape rather than
// inventing a third way to prove a migration live: apply it verbatim, probe
// it, roll back, re-verify nothing survived.
console.log("\n8. router-bound channels (16.F.1) — a door with no bound agent");
{
  const direct = await directClient();
  if (!direct) {
    skip("router-bound channels (16.F.1)", "no direct Postgres client reachable (same requirement as section 7)");
  } else {
    const rows = async (sql, params) => (await direct.query(sql, params)).rows;

    // Baseline over PostgREST — the pooled connection every real request
    // uses — compared after rollback below to prove this section left no
    // trace, the same logic as section 10's own step (f): if rollback had
    // silently failed, a query issued AFTER it returns would see the change.
    const { data: before, error: beforeErr } = await db.from("channels").select("key").order("key");

    try {
      await direct.query("begin");
      await direct.query(readFileSync(MIGRATION_0147, "utf8"));
      check(
        "supabase/migrations/0147_router_bound_channels.sql executes, including its own self-check do-block",
        true,
        "run verbatim, not a copy of its SQL"
      );

      const [{ is_nullable }] = await rows(
        `select is_nullable from information_schema.columns where table_schema='public' and table_name='channels' and column_name='assistant_key'`
      );
      check("channels.assistant_key is nullable after 0147", is_nullable === "YES", is_nullable);

      // The three real doors this whole file already exercises, read over
      // the SAME transaction, to prove the migration changed the column's
      // CAPABILITY and nothing about an existing row's own value.
      const boundBefore = await rows(
        `select key, assistant_key, kind from channels where key in ('mira-lark','mira-web','mira-api') order by key`
      );
      // 16.F.17 (2026-08-26) deliberately flipped mira-lark to routing, so
      // this no longer asserts every real door still holds "mira" -- what
      // this section actually proves is narrower and still true either way:
      // 0147 changed the COLUMN's capability, not any existing row's value.
      // All three rows existing, with whatever value each genuinely holds
      // today, is the property that matters here.
      check(
        "the three real doors still exist with their own (possibly now-null) assistant_key -- 0147 changed the column, not existing data",
        boundBefore.length === 3,
        JSON.stringify(boundBefore)
      );

      // a. THE MECHANISM ITSELF: a routing channel can now exist at all.
      await direct.query(
        `insert into channels (key, assistant_key, kind, name, status) values ('probe-router-16f1', null, 'api', 'Probe router (16.F.1, self-cleaning)', 'active')`
      );
      const [routerRow] = await rows(`select key, assistant_key, kind, status from channels where key = 'probe-router-16f1'`);
      check(
        "a channels row with assistant_key NULL inserts without error -- the NOT NULL constraint is genuinely gone",
        !!routerRow && routerRow.assistant_key === null,
        routerRow ? JSON.stringify(routerRow) : "no row found after insert"
      );

      // b. What agentsBehind() itself queries (channels left-joined to
      // assistants on assistant_key), read over this same connection, since
      // the real function runs over the pooled PostgREST connection and
      // cannot see this uncommitted transaction. Confirms the embed resolves
      // to no agent — the exact shape agentsBehind()'s existing
      // `if (!agent?.key) return [];` guard already turns into `[]`.
      const embedRows = await rows(
        `select c.assistant_key, a.key as agent_key
           from channels c left join assistants a on a.key = c.assistant_key
          where c.key = 'probe-router-16f1'`
      );
      check(
        "the join agentsBehind() reads resolves to no agent row for a routing door -- [] follows from its existing guard, unchanged by this migration",
        embedRows.length === 1 && embedRows[0].agent_key === null,
        JSON.stringify(embedRows)
      );

      // c. THE NAMED GAP, PROVEN RATHER THAN ASSERTED: 0147's own header
      // claims two routing channels of the same kind can coexist, because
      // Postgres does not treat two NULLs as colliding in
      // channels_one_door_per_kind. Checked here, not trusted from the prose.
      let secondRoutingRefused = null;
      try {
        await direct.query(
          `insert into channels (key, assistant_key, kind, name, status) values ('probe-router-16f1b', null, 'api', 'Probe router B (16.F.1, self-cleaning)', 'active')`
        );
      } catch (e) {
        secondRoutingRefused = String(e.message ?? e);
      }
      check(
        "a second routing channel of the SAME kind is NOT refused by channels_one_door_per_kind -- confirms 0147's named gap is real, not merely asserted",
        secondRoutingRefused === null,
        secondRoutingRefused ?? "(both rows coexist, as documented)"
      );

      // d. an existing BOUND door of the same kind is untouched: exactly the
      // pair resolveChannel(db, "mira", "api") filters on still matches
      // exactly one row, with the new routing rows present alongside it.
      const stillOne = await rows(`select key from channels where assistant_key = 'mira' and kind = 'api'`);
      check(
        "exactly one BOUND door still matches (assistant_key='mira', kind='api') -- the new routing rows do not interfere",
        stillOne.length === 1 && stillOne[0].key === "mira-api",
        JSON.stringify(stillOne)
      );

      // e. the unique index still refuses a genuine duplicate BOUND door --
      // 0104's own guarantee, which this migration's header claims survives
      // unchanged for every non-null value.
      let dupeBoundRefused = null;
      try {
        await direct.query(
          `insert into channels (key, assistant_key, kind, name, status) values ('probe-dupe-bound-16f1', 'mira', 'api', 'Probe dupe (should be refused)', 'active')`
        );
      } catch (e) {
        dupeBoundRefused = String(e.message ?? e);
      }
      check(
        "a second BOUND door for (mira, api) is still refused by channels_one_door_per_kind -- 0104's guarantee survives this migration",
        dupeBoundRefused !== null && /channels_one_door_per_kind/.test(dupeBoundRefused),
        dupeBoundRefused ?? "(insert succeeded, which is the defect)"
      );
    } finally {
      await direct.query("rollback").catch(() => {});
    }

    // Nothing survives: re-verified through PostgREST, a genuinely separate
    // connection that could not see the transaction even if it had not been
    // rolled back, and is querying the real committed state at this point.
    const { data: after, error: afterErr } = await db.from("channels").select("key").order("key");
    check(
      "channels' row set is unchanged by this section (identical keys before and after, in the SAME order)",
      !beforeErr && !afterErr && JSON.stringify(before) === JSON.stringify(after),
      afterErr ? afterErr.message : `${(before ?? []).length} row(s) before, ${(after ?? []).length} after`
    );
    const { data: liveCol, error: liveErr } = await db.from("channels").select("assistant_key").eq("key", "mira-api").maybeSingle();
    check(
      "and mira-api is still bound to mira on the live (non-transactional) connection",
      !liveErr && liveCol?.assistant_key === "mira",
      liveErr ? liveErr.message : JSON.stringify(liveCol)
    );

    await direct.end();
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
// process.exitCode, NEVER process.exit() — this file now opens a direct
// Postgres pooler connection for section 7, and CLAUDE.md records the exact
// failure of calling process.exit() with that TLS socket still closing:
// a libuv assertion abort on Windows, printed AFTER every check already
// reported pass, which is the most confusing way available to report a
// clean run.
process.exitCode = failures === 0 ? 0 : 1;
