/**
 * sync-lark-group-members — build the staff directory from GROUP MEMBERSHIP,
 * when the contacts directory is closed to us.
 *
 * WHY THIS EXISTS
 *
 * The proper way to populate `employees` is `sync-lark-users.mjs`, which
 * enumerates the tenant directory. That needs the app's **contacts data range**
 * widened, and on this tenant it never was: the range reads one user, every
 * enumeration route returns `no dept authority error`, and even resolving a
 * known email to an id (`batch_get_id`) only answers for the one in-range
 * person. Verified route by route on 2026-08-15 rather than assumed.
 *
 * Group membership is governed by something else entirely — whether the bot is
 * in the chat — so `GET /im/v1/chats/:id/members` answers with names and
 * open_ids for people the contacts API refuses to admit exist. That is not a
 * loophole being exploited; it is the correct permission model. MIRA can see
 * who is in a room it was invited to.
 *
 * WHAT THIS CAN AND CANNOT GET
 *
 *   name + open_id    yes — enough for MIRA in Lark, where open_id is the key
 *                     the webhook receives and the only thing access control
 *                     needs to match on
 *   email             NO — `contact/v3/users/:id` returns 41050 for anyone
 *                     out of range. So MIRA-Web sign-in cannot map these people
 *                     until an email is added by hand, which the admin console
 *                     already supports
 *   departures        NO — see below
 *
 * ADDITIVE ONLY. NEVER DEACTIVATES.
 *
 * This is the rule that matters most and the easiest to get wrong. Leaving a
 * group is not leaving the company. If this script deactivated people who are
 * no longer in a chat, then removing MIRA from a group — or someone tidying up
 * a project chat — would silently revoke access for everyone in it. The real
 * directory sync deactivates because absence from the TENANT means something;
 * absence from a ROOM does not.
 *
 * So: this fills gaps. `sync-lark-users.mjs` stays the authority the moment the
 * data range is fixed, and the two do not fight, because this one never removes
 * anything and never touches a role.
 *
 *   node scripts/sync-lark-group-members.mjs [--dry-run]
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { recordRun } from "./record-run.mjs";

const LARK_HOST = "https://open.larksuite.com";
const DRY_RUN = process.argv.includes("--dry-run");

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI has no .env.local */
  }
  return env;
}

const env = loadEnvLocal();

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

async function tenantToken() {
  const r = await fetch(`${LARK_HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
  }).then((x) => x.json());
  if (r.code !== 0) throw new Error(`tenant token: ${r.code} ${r.msg}`);
  return r.tenant_access_token;
}

/** Every chat the bot is in. Paginated — MIRA is in one today, not forever. */
async function listChats(token) {
  const chats = [];
  let pageToken = "";
  do {
    const url = `${LARK_HOST}/open-apis/im/v1/chats?page_size=100${pageToken ? `&page_token=${pageToken}` : ""}`;
    const j = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then((x) => x.json());
    if (j.code !== 0) throw new Error(`list chats: ${j.code} ${j.msg}`);
    chats.push(...(j.data?.items ?? []));
    pageToken = j.data?.has_more ? j.data.page_token : "";
  } while (pageToken);
  return chats;
}

async function listMembers(token, chatId) {
  const members = [];
  let pageToken = "";
  do {
    const url =
      `${LARK_HOST}/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members` +
      `?member_id_type=open_id&page_size=100${pageToken ? `&page_token=${pageToken}` : ""}`;
    const j = await fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then((x) => x.json());
    if (j.code !== 0) {
      console.warn(`  could not read members of ${chatId}: ${j.code} ${j.msg}`);
      return members;
    }
    members.push(...(j.data?.items ?? []));
    pageToken = j.data?.has_more ? j.data.page_token : "";
  } while (pageToken);
  return members;
}

// --- gather ----------------------------------------------------------------

const token = await tenantToken();
const chats = await listChats(token);
console.log(`MIRA is in ${chats.length} group${chats.length === 1 ? "" : "s"}.`);

// One person can be in several groups; keep the first name seen. The bot
// itself appears in its own member lists and must not become an employee.
const people = new Map();
for (const chat of chats) {
  const members = await listMembers(token, chat.chat_id);
  const humans = members.filter((m) => m.member_id?.startsWith("ou_"));
  console.log(`  ${JSON.stringify(chat.name)} — ${humans.length} members`);
  for (const m of humans) {
    if (!people.has(m.member_id)) {
      people.set(m.member_id, { openId: m.member_id, name: m.name?.trim() || m.member_id });
    }
  }
}

console.log(`\n${people.size} distinct people across those groups.`);

if (!people.size) {
  console.log("Nothing to sync. Add MIRA to a group containing the team first.");
  process.exit(0);
}

// --- compare against what we hold ------------------------------------------

const { data: existing, error: readErr } = await supabase
  .from("employees")
  .select("id, full_name, lark_open_id, active");
if (readErr) throw new Error(`reading employees: ${readErr.message}`);

const byOpenId = new Map((existing ?? []).filter((e) => e.lark_open_id).map((e) => [e.lark_open_id, e]));

const { data: defaultRole } = await supabase
  .from("roles")
  .select("key, name")
  .eq("is_default", true)
  .maybeSingle();

if (!defaultRole) throw new Error("no default role is set — check /admin/roles");

const toInsert = [];
const toRename = [];
for (const p of people.values()) {
  const known = byOpenId.get(p.openId);
  if (!known) {
    toInsert.push({
      full_name: p.name,
      lark_open_id: p.openId,
      role_key: defaultRole.key,
      active: true,
      // email is deliberately absent, not blank: the profile endpoint refuses
      // out-of-range users, and a fabricated address would be worse than none.
    });
  } else if (known.full_name !== p.name && p.name !== p.openId) {
    toRename.push({ id: known.id, from: known.full_name, to: p.name });
  }
}

console.log(`\nNew people will get the default role: ${defaultRole.name}\n`);
console.log(`  ${toInsert.length} new`);
console.log(`  ${toRename.length} name corrections`);
console.log(`  0 deactivations — leaving a group is not leaving the company, so this never removes anyone`);

if (DRY_RUN) {
  if (toInsert.length) console.log("\nWould add:", toInsert.map((e) => e.full_name).join(", "));
  if (toRename.length) console.log("Would rename:", toRename.map((r) => `${r.from} -> ${r.to}`).join(", "));
  console.log("\n--dry-run: nothing written.");
  process.exit(0);
}

if (toInsert.length) {
  const { error } = await supabase.from("employees").insert(toInsert);
  if (error) throw new Error(`inserting employees: ${error.message}`);
}
for (const r of toRename) {
  const { error } = await supabase.from("employees").update({ full_name: r.to }).eq("id", r.id);
  if (error) console.error(`  could not rename ${r.from}: ${error.message}`);
}

await writeAuditLog(supabase, {
  actorType: "system",
  actorId: "sync-lark-group-members.mjs",
  entityTable: "employees",
  action: "update",
  metadata: {
    groups: chats.length,
    people_seen: people.size,
    inserted: toInsert.length,
    renamed: toRename.length,
    default_role: defaultRole.key,
    note: "group-membership fallback; contacts data range is closed",
  },
});

await recordRun("lark_directory", {
  status: "degraded",
  summary:
    `${people.size} people from ${chats.length} group(s): ${toInsert.length} added, ${toRename.length} renamed. ` +
    `Names and Lark ids only — no email, because the contacts data range is still closed.`,
});

console.log(`\nDone. ${toInsert.length} added, ${toRename.length} renamed.`);
console.log("Review them under /admin/people and set roles before switching BRAIN_ACCESS_MODE to whitelist.");
console.log("These people have NO email address, so they can use MIRA in Lark but not MIRA-Web.");
console.log("Add an email per person in the console if they need web access.");
