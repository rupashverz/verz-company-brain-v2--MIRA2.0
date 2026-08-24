/**
 * sync-lark-users — populate `employees` from the Lark directory.
 *
 * This is what makes whitelist mode possible: until the directory exists,
 * "only people in employees may use the Brain" would mean nobody but the
 * seeded super admin.
 *
 * BOT IDENTITY, NOT A PERSONAL LOGIN
 *
 * Runs on MIRA's own app credentials, so it can be scheduled. The obvious
 * alternative — `lark-cli contact +search-user` — requires `--as user`, which
 * means Rupash's OAuth token from his OS keychain: the exact dependency that
 * made the Lark renewals sync unschedulable until today. Probed before
 * building, and both endpoints this needs accept `contact:contact.base:readonly`:
 *
 *   GET /contact/v3/users/find_by_department  -> 99991672, accepts contact.base
 *   GET /contact/v3/users/:open_id            -> 99991672, accepts contact.base
 *
 * WHAT SYNCS, AND WHAT DOES NOT
 *
 *   joins Lark           -> added here, with the default role
 *   frozen / resigned    -> DEACTIVATED here (loses access, keeps history)
 *   reinstated in Lark   -> reactivated here
 *   removed from Lark    -> DEACTIVATED here, never deleted
 *   name or email change -> updated here
 *   SUPER ADMIN          -> never deactivated by this job, in any of the above
 *
 * DEACTIVATE, NEVER DELETE. Six foreign keys point at employees, including
 * every logged conversation and every audit entry naming who did what.
 * Deleting a person to mirror a Lark change would either orphan that history
 * or cascade it away, and the question "who asked this?" would stop having an
 * answer for anyone who had ever left. Deactivating removes access — which is
 * the part that matters — and keeps the record.
 *
 * WHAT IT WILL AND WILL NOT TOUCH
 *
 * It writes identity — name, email, open_id — and assigns the DEFAULT ROLE to
 * people it has never seen. It never changes an existing person's role and
 * never removes an adjustment: those are human decisions, and a nightly job
 * quietly reverting them would make the console untrustworthy.
 *
 * 16.D.4: it ALSO keeps employee_channel_identities (channel_kind='lark') in
 * step with employees.lark_open_id, unconditionally, every run — the ONE
 * writer that ever needs to know what Lark currently says a person's open_id
 * is, rather than a second sync built to answer the same question. See
 * migration 0138 for why the column stays live alongside the new table.
 *
 *   node scripts/sync-lark-users.mjs            # write
 *   node scripts/sync-lark-users.mjs --dry-run  # report only
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { recordRun } from "./record-run.mjs";
import { fetchAllOrdered } from "./paginate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const LARK_HOST = "https://open.larksuite.com";
const DRY_RUN = process.argv.includes("--dry-run");

/**
 * Below this many users, the sync refuses to deactivate anybody.
 *
 * A partial fetch — a rate limit, a dropped page, a scope revoked halfway —
 * would otherwise look identical to "everyone left the company", and the sync
 * would deactivate the entire directory in one run. Cheap guard against an
 * expensive mistake.
 */
const MIN_USERS_TO_TRUST_DEACTIVATION = 5;

function loadEnvLocal() {
  const env = {};
  for (const line of readFileSync(path.join(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

const env = loadEnvLocal();
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

async function tenantToken() {
  const res = await fetch(`${LARK_HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
  });
  const body = await res.json();
  // Lark answers HTTP 200 with a non-zero code on failure — checking res.ok
  // alone is the trap this codebase has hit before.
  if (body.code !== 0 || !body.tenant_access_token) {
    throw new Error(`[lark] token rejected: code=${body.code} msg=${body.msg}`);
  }
  return body.tenant_access_token;
}

async function larkGet(token, pathAndQuery) {
  const res = await fetch(`${LARK_HOST}${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await res.json();
  if (body.code !== 0) {
    const missing = body.msg?.match(/\[(.*?)\]/)?.[1];
    throw new Error(
      `[lark] ${pathAndQuery} rejected: code=${body.code} msg=${body.msg}` +
        (missing ? `\n  -> grant one of: ${missing}` : "")
    );
  }
  return body.data;
}

/**
 * Everyone the app is AUTHORISED to see, from Lark's own answer to that
 * question.
 *
 * The first version walked the department tree, and that was the wrong shape.
 * Walking departments needs department authority, which the app does not have
 * and answers 40004 "no dept authority" — a hard failure that returns nothing
 * even when the app can plainly read individual people.
 *
 * /contact/v3/scopes returns exactly the user ids within the app's granted
 * availability, whatever that has been set to. So this works at every size of
 * grant: it returns one person today because the app's data range is one
 * person, and returns the whole company the moment that range is widened in
 * the Admin Console. No department permission is involved at any point.
 *
 * It is also honest in a way the department walk was not: what comes back IS
 * the app's authority, so the count printed below is the real scope of what
 * this sync can ever see.
 */
/**
 * Verz's own people, by email domain — an ALLOWLIST, not a denylist.
 *
 * WHY THIS EXISTS
 *
 * Opening the contacts data range revealed that Verz's Lark tenant is not just
 * Verz Design. Of 126 people: 50 on @verzdesign.com, 28 on @verzconsulting.com
 * (the sister company), 43 on Gmail addresses that all carry "verz" (the
 * offshore team), and — the reason this function exists — **5 people from two
 * outside companies**, `dotsquares.com` and `expericia.com`.
 *
 * The default role is Staff, which can read client records, renewals, tickets
 * and SOPs. Handing that to a third-party development agency because they
 * happen to share a chat tool is not a decision a sync script should make
 * silently, so it does not: outside domains are imported as `suspended`, the
 * role that holds nothing, and listed at the end for Rupash to decide on.
 *
 * ALLOWLIST, DELIBERATELY. A denylist of known vendors fails open — the next
 * agency added to the tenant would quietly inherit Staff. This way an
 * unrecognised domain gets nothing until somebody looks at it, which is the
 * same direction every other decision in this system fails.
 *
 * The Gmail rule is evidence, not a guess: all 43 personal addresses observed
 * contain "verz" (`poonam.verz19@`, `vaibhavverz4@`, `verz.jay2@`). It is a
 * weak signal and it is meant to be — someone it gets wrong lands suspended
 * and visible, not granted and invisible.
 */
const VERZ_DOMAINS = ["verzdesign.com", "verzconsulting.com"];

function isExternalDomain(email) {
  if (!email) return true; // no address, no evidence, no access
  const [local, domain] = email.toLowerCase().split("@");
  if (!domain) return true;
  if (VERZ_DOMAINS.includes(domain)) return false;
  if (local?.includes("verz")) return false; // the offshore team's Gmail pattern
  return true;
}

const externalFound = [];

async function authorisedUserIds(token) {
  // `/contact/v3/scopes` returns TWO things, and reading only the first is a
  // bug that hides most of the company.
  //
  // It answers with `user_ids` — people granted individually — AND
  // `department_ids` — whole departments granted wholesale. An earlier version
  // of this function read `user_ids` alone. The moment the data range was
  // actually opened, that returned **7 users while the tenant held 126**: the
  // other 119 were inside the 5 departments it was ignoring, and it would have
  // reported a clean, successful sync covering 6% of the staff.
  //
  // Same failure shape as the `.select()` 1000-row cap and the stale Lark
  // base: no error, plausible-looking output, quietly wrong. Which is why the
  // count is printed and MIN_USERS_TO_TRUST_DEACTIVATION exists.
  const ids = new Set();
  const departments = new Set();

  let pageToken = "";
  for (;;) {
    const q =
      `/open-apis/contact/v3/scopes?user_id_type=open_id&department_id_type=open_department_id` +
      `&page_size=100${pageToken ? `&page_token=${pageToken}` : ""}`;
    const data = await larkGet(token, q);
    for (const id of data.user_ids ?? []) ids.add(id);
    for (const d of data.department_ids ?? []) departments.add(d);
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }

  // Walk each granted department AND its descendants. A department grant covers
  // the sub-tree, but `find_by_department` only answers for the department you
  // name — so the tree has to be walked or every nested team is missed.
  //
  // Breadth-first with a seen-set: `depthOf()` in sync-lark.mjs exists because
  // the Lark hierarchy is deeper than its documentation implies, and an org
  // chart is no different.
  const seen = new Set();
  const queue = [...departments];
  while (queue.length) {
    const dept = queue.shift();
    if (seen.has(dept)) continue;
    seen.add(dept);

    let childToken = "";
    for (;;) {
      const q =
        `/open-apis/contact/v3/departments/${encodeURIComponent(dept)}/children` +
        `?department_id_type=open_department_id&page_size=50${childToken ? `&page_token=${childToken}` : ""}`;
      const data = await larkGet(token, q);
      for (const c of data.items ?? []) {
        if (!seen.has(c.open_department_id)) queue.push(c.open_department_id);
      }
      if (!data.has_more || !data.page_token) break;
      childToken = data.page_token;
    }

    let userToken = "";
    for (;;) {
      const q =
        `/open-apis/contact/v3/users/find_by_department?department_id=${encodeURIComponent(dept)}` +
        `&department_id_type=open_department_id&user_id_type=open_id&page_size=50` +
        `${userToken ? `&page_token=${userToken}` : ""}`;
      const data = await larkGet(token, q);
      for (const u of data.items ?? []) if (u.open_id) ids.add(u.open_id);
      if (!data.has_more || !data.page_token) break;
      userToken = data.page_token;
    }
  }

  if (seen.size) console.log(`  walked ${seen.size} departments`);
  return [...ids];
}

/** Details for those ids. 50 per call is Lark's cap on the batch endpoint. */
async function fetchUsers(token, openIds) {
  const users = [];
  for (let i = 0; i < openIds.length; i += 50) {
    const batch = openIds.slice(i, i + 50);
    const q =
      `/open-apis/contact/v3/users/batch?user_id_type=open_id&` +
      batch.map((id) => `user_ids=${encodeURIComponent(id)}`).join("&");
    const data = await larkGet(token, q);
    users.push(...(data.items ?? []));
  }
  return users;
}

/** Read every existing row; `.select()` alone stops at 1000 with no warning. */
async function fetchAll(table, columns, opts) {
  return fetchAllOrdered(supabase, table, columns, opts);
}

// ---------------------------------------------------------------------------

console.log(DRY_RUN ? "DRY RUN — no writes\n" : "");
const token = await tenantToken();

console.log("Reading the Lark directory...");
const authorisedIds = await authorisedUserIds(token);
console.log(`  the app is authorised to see ${authorisedIds.length} user(s)`);

const larkUsers = await fetchUsers(token, authorisedIds);
console.log(`  fetched ${larkUsers.length}`);

const withEmail = larkUsers.filter((u) => u.email || u.enterprise_email).length;
console.log(`  ${withEmail} of ${larkUsers.length} have an email address\n`);

// The whole company is not one person. Saying so beats a sync that looks like
// it worked while quietly covering a fraction of the staff — the same class of
// failure as a backup that silently holds fewer rows than the table.
if (authorisedIds.length < MIN_USERS_TO_TRUST_DEACTIVATION) {
  console.log(
    "  NOTE: that is the app's ENTIRE data range, not a partial read. Widen it in\n" +
      "  the Lark ADMIN console (the app's availability / visible members) to cover\n" +
      "  everyone this sync should manage. Until then people are added by hand in\n" +
      "  /admin/people, and this run will not deactivate anybody.\n"
  );
}

if (withEmail < larkUsers.length) {
  console.log(
    "  Those without an address are recognised by MIRA in Lark (which matches on\n" +
      "  open_id) but not on MIRA-Web (which matches on email). Add one for them in\n" +
      "  /admin/people.\n"
  );
}


const { data: defaultRole } = await supabase
  .from("roles")
  .select("key, name")
  .eq("is_default", true)
  .maybeSingle();
if (!defaultRole) throw new Error("No default role is set — one role must have is_default = true.");
console.log(`New people will get the default role: ${defaultRole.name}\n`);

const existing = await fetchAll("employees", "id, full_name, email, lark_open_id, role_key, active, is_super_admin, active_locked");
const byLarkId = new Map(existing.filter((e) => e.lark_open_id).map((e) => [e.lark_open_id, e]));
const byEmail = new Map(existing.filter((e) => e.email).map((e) => [e.email.toLowerCase(), e]));

const toInsert = [];
const toUpdate = [];
const aliasesToAdd = [];
// 16.D.4 — every matched employee's CURRENT open_id, unconditionally, not
// only the ones whose patch changed it. Cheap at 126 rows and it is what
// keeps employee_channel_identities from ever being able to drift behind
// employees.lark_open_id: the same "re-upsert every record on every run"
// choice sync-lark.mjs already makes for service_lines, for the identical
// reason — a conditional write here would need its own proof of never
// missing a case, where an unconditional one needs none.
const channelIdentitiesToUpsert = [];

/**
 * Is this person currently a working member of staff, per Lark?
 *
 * Presence in the directory is not the same as being active — Lark keeps
 * resigned and frozen accounts listed. Reading only presence would leave
 * someone who left the company last month with full access to client
 * contracts, which is the exact hole this whole phase exists to close.
 *
 * Written permissively: only the flags Lark actually sets count against
 * someone. A future field we do not know about should not silently suspend
 * the team.
 */
function isActiveInLark(u) {
  const s = u.status ?? {};
  if (s.is_frozen || s.is_resigned || s.is_exited) return false;
  if (s.is_activated === false) return false;
  return true;
}

/**
 * Is this error "the table is not there", as opposed to "the write failed"?
 *
 * Same shape as access.ts's isMissingFunction, one schema object over — this
 * script can run (on a cron, independent of any Vercel deploy) in the gap
 * between `supabase db push` applying 0138 and never, so a fresh checkout that
 * has not migrated yet must not crash the whole sync over a table that is
 * additive by design. employees.lark_open_id is written above regardless, so
 * absence here costs nothing today — see the migration's own header for why
 * that column stays authoritative for every other reader in the meantime.
 */
function isMissingRelation(error) {
  if (!error) return false;
  const code = error.code ?? "";
  if (code === "PGRST205" || code === "42P01") return true;
  return /could not find the table|does not exist/i.test(error.message ?? "");
}

for (const u of larkUsers) {
  const email = (u.email || u.enterprise_email || null)?.toLowerCase() ?? null;
  const name = u.name || u.en_name || email || u.open_id;
  const activeInLark = isActiveInLark(u);

  // Match on open_id first, then email — so a person seeded by hand (Rupash)
  // or created by an earlier sync is recognised rather than duplicated.
  const match = byLarkId.get(u.open_id) ?? (email ? byEmail.get(email) : undefined);

  if (!match) {
    // Someone who is already frozen or resigned in Lark is recorded but not
    // activated — they exist for history and attribution, without access.
    const external = isExternalDomain(email);
    if (external) externalFound.push(`${name} <${email}>`);
    toInsert.push({
      full_name: name,
      email,
      lark_open_id: u.open_id,
      // Everyone is IMPORTED, so the directory is complete and whitelist mode
      // has a full picture. But an outside company does not get the default
      // role — see isExternalDomain().
      role_key: external ? "suspended" : defaultRole.key,
      active: activeInLark,
    });
    continue;
  }
  // Lark can carry both a personal and an enterprise address for one person.
  // Both are recorded so either resolves; the trigger in 0031 keeps
  // employees.email pointing at the primary.
  for (const alias of [u.email, u.enterprise_email].filter(Boolean)) {
    aliasesToAdd.push({ employee_id: match.id, email: alias.toLowerCase(), source: "lark" });
  }
  channelIdentitiesToUpsert.push({
    employee_id: match.id,
    channel_kind: "lark",
    external_id: u.open_id,
    source: "lark",
  });

  // Identity only. Role and adjustments are human decisions and this job must
  // never quietly revert them — a console you cannot trust to hold its
  // settings overnight is worse than no console.
  const patch = {};
  if (match.lark_open_id !== u.open_id) patch.lark_open_id = u.open_id;
  if (email && match.email !== email) patch.email = email;
  if (match.full_name !== name) patch.full_name = name;
  // Lark's status is authoritative in BOTH directions — someone frozen there
  // loses access here, someone reinstated gets it back. A super admin is the
  // one exception: locking the administrator out of the system that grants
  // access is a failure this project guards against structurally, and a
  // directory hiccup should not be able to do it either.
  if (match.active !== activeInLark && !match.is_super_admin) patch.active = activeInLark;
  if (Object.keys(patch).length) toUpdate.push({ id: match.id, name: match.full_name, patch });
}

// Anyone in `employees` that Lark no longer returns.
//
// MATCHED ON EMAIL AS WELL AS open_id, AND THAT IS NOT BELT-AND-BRACES.
// `open_id` is scoped to the APP, not the tenant: the same person has a
// different one under every Lark app. Pointing this repo at a second app
// therefore changes all 126 ids at once, and the old version of this check —
// `seen` built from the NEW ids, `existing` read before the update, both
// compared on open_id alone — concluded that every single person had left the
// company. It deactivated 125 of 126 in one run.
//
// MIN_USERS_TO_TRUST_DEACTIVATION did not save it, because 126 users came back
// perfectly well. That guard is about a partial FETCH; this is an identity
// namespace change, which looks identical on the open_id axis and completely
// different on the email one. Email is stable across apps, so a person Lark
// still lists is now recognised whichever id they arrive under.
const seen = new Set(larkUsers.map((u) => u.open_id));
const seenEmails = new Set(
  larkUsers.flatMap((u) => [u.email, u.enterprise_email].filter(Boolean).map((s) => s.toLowerCase()))
);
const gone = existing.filter(
  (e) =>
    e.lark_open_id &&
    !seen.has(e.lark_open_id) &&
    !(e.email && seenEmails.has(e.email.toLowerCase())) &&
    e.active &&
    !e.is_super_admin
);

const frozen = larkUsers.filter((u) => !isActiveInLark(u)).length;
console.log(`  ${toInsert.length} new`);
console.log(`  ${toUpdate.length} to update (name, email, or active status)`);
console.log(`  ${gone.length} no longer in Lark — will be DEACTIVATED, never deleted`);
if (frozen) console.log(`  ${frozen} listed in Lark but frozen/resigned — no access`);

if (gone.length && larkUsers.length < MIN_USERS_TO_TRUST_DEACTIVATION) {
  console.log(
    `\n  REFUSING to deactivate: only ${larkUsers.length} user(s) came back, which\n` +
      `  looks more like a partial fetch than a company that emptied out.`
  );
}

if (externalFound.length) {
  console.log(
    `\n  ${externalFound.length} of those are from OUTSIDE companies and are being imported as` +
      ` "suspended" (no capabilities) rather than ${defaultRole.name}:`
  );
  for (const p of externalFound) console.log(`    ${p}`);
  console.log(`  Give them a role in /admin/people if any of them should have access.`);
}

if (DRY_RUN) {
  if (toInsert.length) console.log("\nWould add:", toInsert.slice(0, 10).map((e) => e.full_name).join(", ") + (toInsert.length > 10 ? " …" : ""));
  if (gone.length) console.log("Would deactivate:", gone.map((e) => e.full_name).join(", "));
  console.log("\n--dry-run: nothing written.");
  process.exit(0);
}

if (toInsert.length) {
  // .select() back, unlike the plain insert every other write in this script
  // uses — a brand-new employee has no id until Postgres assigns one, and
  // channelIdentitiesToUpsert needs the real id, not the open_id it was
  // matched by.
  const { data: inserted, error } = await supabase.from("employees").insert(toInsert).select("id, lark_open_id");
  if (error) throw new Error(`inserting employees: ${error.message}`);
  for (const row of inserted ?? []) {
    if (row.lark_open_id) {
      channelIdentitiesToUpsert.push({
        employee_id: row.id,
        channel_kind: "lark",
        external_id: row.lark_open_id,
        source: "lark",
      });
    }
  }
}

for (const u of toUpdate) {
  const { error } = await supabase.from("employees").update(u.patch).eq("id", u.id);
  if (error) console.error(`  updating ${u.name}: ${error.message}`);
}

// Aliases are INSERTED, never reconciled by deletion. An address added by
// hand in the console must survive a sync that does not see it — Lark is not
// the only place a working email can come from.
let aliasesAdded = 0;
for (const a of aliasesToAdd) {
  const { error } = await supabase.from("employee_emails").insert(a);
  if (!error) aliasesAdded++;
  // 23505 = the address is already recorded, which is the normal case on
  // every run after the first.
  else if (error.code !== "23505") console.error(`  alias ${a.email}: ${error.message}`);
}
if (aliasesAdded) console.log(`  ${aliasesAdded} additional email address(es) recorded`);

// 16.D.4 — the per-channel identity table, kept current by the SAME sync
// that has always written employees.lark_open_id, not a second driftable
// copy. Every matched-or-inserted employee's CURRENT open_id is upserted
// unconditionally (see the comment on channelIdentitiesToUpsert's
// declaration); this is what makes an app change like the MIRA -> MIRA 2.0
// one a data update the very next scheduled run, rather than a value that
// silently sits wrong until somebody happens to look.
let channelIdentitiesUpserted = 0;
if (channelIdentitiesToUpsert.length) {
  const { error } = await supabase
    .from("employee_channel_identities")
    .upsert(channelIdentitiesToUpsert, { onConflict: "employee_id,channel_kind" });
  if (error) {
    if (isMissingRelation(error)) {
      console.log(
        "  employee_channel_identities does not exist yet (migration 0138 not applied) — " +
          "skipping the per-channel identity upsert. employees.lark_open_id was still written above."
      );
    } else {
      console.error(`  upserting employee_channel_identities: ${error.message}`);
    }
  } else {
    channelIdentitiesUpserted = channelIdentitiesToUpsert.length;
    console.log(`  ${channelIdentitiesUpserted} employee_channel_identities row(s) kept in sync (16.D.4)`);
  }
}

let deactivated = 0;
if (larkUsers.length >= MIN_USERS_TO_TRUST_DEACTIVATION) {
  for (const e of gone) {
    // The database refuses to deactivate the last active super admin
    // (trigger, migration 0029). Surfacing that rather than swallowing it.
    // A HUMAN DECISION OUTRANKS THIS SYNC (migration 0055). Somebody an
    // admin switched on or off by hand carries active_locked, and this job
    // must leave them alone — otherwise an admin deactivating someone at 10am
    // finds them back at 2am, with nothing admitting it happened.
    if (e.active_locked) {
      console.log(`  skipping ${e.full_name} — active state was set by hand in the console`);
      continue;
    }
    const { error } = await supabase.from("employees").update({ active: false }).eq("id", e.id);
    if (error) console.error(`  could not deactivate ${e.full_name}: ${error.message}`);
    else deactivated++;
  }
}

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "sync-lark-users.mjs",
  entityTable: "employees",
  action: "update",
  metadata: {
    lark_users: larkUsers.length,
    inserted: toInsert.length,
    updated: toUpdate.length,
    deactivated,
    default_role: defaultRole.key,
    channel_identities_upserted: channelIdentitiesUpserted,
  },
});

// Not reached on --dry-run: that path exits above, so a dry run cannot make
// the console report a sync that never wrote anything.
//
// 'degraded' when the directory holds one person, because that is exactly what
// this job looks like when the app's contacts DATA RANGE was never widened —
// it succeeds, writes nothing, and reports success. The whole reason this
// column exists is so that state is visible rather than silent.
await recordRun("lark_directory", {
  status: larkUsers.length <= 1 ? "degraded" : "ok",
  summary:
    larkUsers.length <= 1
      ? `Lark returned ${larkUsers.length} user — the app's contacts data range was never widened, so this sync cannot see the company. See lark:doctor check 6.`
      : `${larkUsers.length} in Lark: ${toInsert.length} added, ${toUpdate.length} updated, ${deactivated} deactivated`,
});

console.log(`\nDone. ${toInsert.length} added, ${toUpdate.length} updated, ${deactivated} deactivated.`);
console.log("Review them under /admin/people before switching BRAIN_ACCESS_MODE to whitelist.");
