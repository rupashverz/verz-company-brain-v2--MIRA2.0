/**
 * lark-doctor — one command that answers "is MIRA working, and has anything
 * actually arrived?"
 *
 * WHY THIS EXISTS
 *
 * Getting MIRA live took an embarrassing number of round trips, and every one
 * of them was the same shape: Rupash changes something in the Lark console,
 * says "check now", and I run four or five ad-hoc curl commands to find out
 * which layer is still wrong. The layers fail independently and every failure
 * looks identical from the chat — silence:
 *
 *   1. app credentials      -> can we even mint a token?
 *   2. scopes granted       -> and released? a version snapshots its scopes
 *   3. EVENT SUBSCRIBED     -> the one that was actually missing; the app had
 *                              every scope and `events: []`, so Lark had
 *                              nothing to push
 *   4. Base access          -> gated separately from the API scope
 *   5. CONTACTS DATA RANGE  -> holding the contact scopes says nothing about
 *                              WHICH people they reach; the default reaches
 *                              one
 *   6. deliveries           -> is anything reaching the endpoint at all
 *
 * Each check states what it proves, so a failure names its own fix instead of
 * needing someone to remember which of five things it was.
 *
 *   node scripts/lark-doctor.mjs
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const LARK_HOST = "https://open.larksuite.com";
const BASE_TOKEN = "ONS5b3T0RaFxcjsdq5buaQP1smd";
const TABLE_ID = "tblXOwOgQnqtrMxs";

function loadEnvLocal() {
  const env = {};
  for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

let failures = 0;
const ok = (label, detail) => console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
const bad = (label, detail, fix) => {
  failures++;
  console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  if (fix) console.log(`        fix: ${fix}`);
};

const env = loadEnvLocal();

console.log("MIRA health check\n");

// --- 1. credentials --------------------------------------------------------
let token = null;
{
  const r = await fetch(`${LARK_HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
  }).then((x) => x.json());
  if (r.code === 0 && r.tenant_access_token) {
    token = r.tenant_access_token;
    ok("app credentials mint a tenant token", `expires in ${r.expire}s`);
  } else {
    bad("app credentials", `code ${r.code}: ${r.msg}`, "check LARK_APP_ID / LARK_APP_SECRET in .env.local and Vercel");
  }
}

// --- 2 & 3. the published version: scopes AND events -----------------------
//
// Both live on the VERSION, not on the app: a version snapshots its
// configuration at release time, so changing something and not re-releasing
// leaves the live app on the old snapshot. That is not obvious, and it is
// exactly how `events: []` survived several rounds of "I approved it".
if (token) {
  const r = await fetch(
    `${LARK_HOST}/open-apis/application/v6/applications/${env.LARK_APP_ID}/app_versions?lang=en_us&page_size=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  ).then((x) => x.json());

  if (r.code !== 0) {
    bad("read app versions", `code ${r.code}: ${r.msg}`, "grant application:application:self_manage and release a version");
  } else {
    const published = (r.data.items ?? []).filter((v) => v.publish_time);
    const live = published.sort((a, b) => Number(b.publish_time) - Number(a.publish_time))[0];
    if (!live) {
      bad("a published version exists", "none", "Version Management & Release -> Create version -> release");
    } else {
      const when = new Date(Number(live.publish_time) * 1000).toISOString();
      ok("published version", `${live.version_id} at ${when}`);

      // The event subscription. Lark returns the event's DISPLAY NAME, which
      // is localised — "接收消息" is what a Receive-Messages subscription looks
      // like even on an English console. Matching on the key alone would
      // report a correctly configured app as broken.
      const events = live.events ?? [];
      const receives = events.some((e) => /receive|接收/i.test(String(e)));
      if (receives) ok("subscribed to the message event", JSON.stringify(events));
      else
        bad(
          "subscribed to the message event",
          `events: ${JSON.stringify(events)}`,
          "Events & Callbacks -> Event Configuration -> Events added -> add im.message.receive_v1, THEN release a new version"
        );

      const scopes = (live.scopes ?? []).map((s) => s.scope ?? s);
      const need = [
        ["im:message.p2p_msg:readonly", "receive direct messages"],
        ["im:message.group_at_msg:readonly", "receive group @-mentions"],
        ["im:message:send_as_bot", "reply"],
        ["im:message.reactions:write_only", "the acknowledgement reaction"],
        ["base:record:read", "the renewals sync"],
      ];
      const missing = need.filter(([s]) => !scopes.includes(s));
      if (!missing.length) ok("all required scopes on the live version", `${scopes.length} total`);
      else
        bad(
          "scopes on the live version",
          `missing ${missing.map(([s, why]) => `${s} (${why})`).join(", ")}`,
          "grant them, then release a NEW version — a version keeps the scopes it had when it was released"
        );
    }
  }
}

// --- 4. Base access, tested THROUGH LARK-CLI because that is what the sync
//        uses ---------------------------------------------------------------
//
// The first version of this check called the REST endpoint
// /open-apis/bitable/v1/.../records directly and reported a confident FAIL
// while the sync was working perfectly. That endpoint is governed by
// bitable:app / bitable:app:readonly / base:record:retrieve — a different
// scope family from the base:record:read that lark-cli's `+record-list`
// needs, so the check was asking a question nobody had to answer.
//
// A health check that fails while the system works is worse than no check:
// it sends someone to fix something that is not broken. So this shells out
// exactly the way sync-lark.mjs does, and proves the thing that matters —
// can the SYNC read the Base as the app.
{
  const profile = env.LARK_CLI_PROFILE;
  if (!profile) {
    bad(
      "LARK_CLI_PROFILE is set",
      "not set",
      "add LARK_CLI_PROFILE=mira to .env.local — without it lark-cli falls back to a personal login and the sync cannot be scheduled"
    );
  } else {
    const args = ["lark-cli", "--profile", profile, "base", "+record-list",
      "--base-token", BASE_TOKEN, "--table-id", TABLE_ID,
      "--limit", "1", "--as", "bot", "--format", "json"];
    try {
      // shell:true for the same Windows npx-resolution reason as the sync.
      const out = execFileSync("npx", args, { encoding: "utf8", maxBuffer: 1024 * 1024 * 8, shell: true });
      const parsed = JSON.parse(out);
      if (parsed.ok === false) {
        const code = parsed.error?.code;
        bad(
          "the sync can read the renewals Base as the app",
          `${code}: ${parsed.error?.message ?? "unknown"}`,
          code === 91403
            ? "open the Base -> Share -> add MIRA. The scope alone is not enough; Lark gates the document separately"
            : "grant base:record:read and release a new version"
        );
      } else {
        ok("the sync can read the renewals Base as the app", `identity ${parsed.identity}`);
      }
    } catch (err) {
      bad("run lark-cli", String(err.message ?? err).slice(0, 160),
        `check that profile "${profile}" exists: npx lark-cli profile list`);
    }
  }
}

// --- 5. the contacts DATA RANGE -------------------------------------------
//
// A scope and a data range are two different things, and holding the scope
// tells you nothing about how many people it reaches. MIRA held
// contact:user.base:readonly, contact:contact.base:readonly and
// contact:user.email:readonly on a published, approved version — and could
// see exactly one user: the app's own owner.
//
// That is the default ("consistent with app availability"), and it makes both
// halves of the directory sync silently no-ops rather than errors. The nightly
// sync reports success having enumerated one person. The real-time
// contact.user.* events fire only for people inside the range, so nobody
// else's join/leave/rename is ever pushed. Both look healthy. Neither covers
// the company.
//
// Per Lark's own docs the range must be published and pass review before it
// takes effect — the same version-snapshot trap as scopes and events, which
// means SETTING IT AFTER THE LAST PUBLISH DOES NOTHING. Order matters: set
// the range first, release after.
if (token) {
  const r = await fetch(`${LARK_HOST}/open-apis/contact/v3/scopes?user_id_type=open_id&page_size=100`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then((x) => x.json());

  if (r.code !== 0) {
    bad("read the contacts data range", `code ${r.code}: ${r.msg}`,
      "grant contact:contact.base:readonly and release a new version");
  } else {
    const users = (r.data?.user_ids ?? []).length;
    const depts = (r.data?.department_ids ?? []).length;
    // One user is the tell-tale: it means the range was never widened off the
    // default, not that Verz employs one person.
    if (users <= 1 && depts === 0) {
      bad(
        "the contacts data range covers the company",
        `${users} user${users === 1 ? "" : "s"} visible, 0 departments — this is the default, not a real range`,
        "Developer Console -> the app -> Development Configuration -> Permissions & Scopes -> the Contacts " +
          "permission scope block -> Configure -> All employees -> Confirm. THEN release a new version: the " +
          "range is snapshotted at release like everything else, so setting it after a publish has no effect."
      );
    } else {
      ok("the contacts data range covers the company",
        `${users} users${depts ? `, ${depts} departments` : ""} visible${r.data?.has_more ? " (paged)" : ""}`);
    }
  }
}

// --- 6. has anything actually arrived? ------------------------------------
//
// The point of the whole exercise. Probe rows are excluded by name so a
// developer's own testing cannot be mistaken for a working bot — which very
// nearly happened.
{
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });
  const { data, error } = await supabase
    .from("lark_events")
    .select("event_id, created_at, question, status, error")
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    bad("read lark_events", error.message);
  } else {
    // Every prefix this script or its author has ever used to poke the endpoint.
    // Miss one and a developer probe is counted as a working bot, which is the
    // precise mistake this whole check exists to prevent.
    const isProbe = (id) => /^(selftest|timing|ackcheck|ackproof|ackresult|dmtest|probe|rejected)/.test(id);
    const real = (data ?? []).filter((r) => !isProbe(r.event_id));
    const rejected = (data ?? []).filter((r) => r.status === "rejected");

    if (real.length) {
      ok("real messages have reached the endpoint", `${real.length} of the last 20`);
      for (const r of real.slice(0, 5)) {
        console.log(`        ${r.created_at.slice(0, 19)}  ${r.status.padEnd(10)} ${JSON.stringify(r.question ?? "").slice(0, 60)}`);
        if (r.error) console.log(`          error: ${r.error.slice(0, 120)}`);
      }
    } else {
      bad(
        "real messages have reached the endpoint",
        "none — every recent row is a developer probe",
        "send MIRA a direct message. If nothing appears here afterwards, Lark is not delivering: check the event subscription above and that the Event Configuration Request URL saved without an error"
      );
    }
    if (rejected.length) {
      console.log(`\n  NOTE  ${rejected.length} refused deliveries recorded — these are real attempts that failed auth:`);
      for (const r of rejected.slice(0, 3)) console.log(`        ${r.created_at.slice(0, 19)}  ${r.error}`);
    }
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
