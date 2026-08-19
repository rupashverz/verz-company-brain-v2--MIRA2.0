#!/usr/bin/env node
/**
 * The Overview's "needs attention" list, delivered rather than waited for.
 * Roadmap §2.10.6.1.
 *
 * A dashboard only helps the person who remembers to open it. Everything this
 * sends already exists on `/admin` and has existed for days; what was missing
 * was anything that makes it arrive.
 *
 * IT SENDS NOTHING WHEN THERE IS NOTHING, and that is the whole design. A daily
 * message saying "all clear" trains the reader to archive it unread, and then
 * the one that matters is archived unread too. Silence means fine; a message
 * means look. `--force` overrides that for testing, and says so in the message.
 *
 * THE ATTENTION RULES ARE THE OVERVIEW'S, not a second set written here. They
 * are duplicated in one direction only — this script reads the same tables and
 * applies the same thresholds — because the alternative is an API route the
 * workflow would have to authenticate to, and a divergence would show up as the
 * digest and the screen disagreeing, which is visible rather than silent.
 *
 *   node scripts/send-digest.mjs           send only if something needs attention
 *   node scripts/send-digest.mjs --force   send regardless, for testing
 *   node scripts/send-digest.mjs --dry-run print it, send nothing
 */
import { createClient } from "@supabase/supabase-js";
import { fillTemplate } from "../lib/fill-template.mjs";

const FORCE = process.argv.includes("--force");
const DRY = process.argv.includes("--dry-run");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

const since7 = new Date(Date.now() - 7 * 86_400_000).toISOString();

const [
  { data: recent },
  { data: connections },
  { data: models },
  { count: unhealthySites },
  { count: blockedChats },
  { data: knowledge },
] = await Promise.all([
  supabase
    .from("ai_conversations")
    .select("channel, cost_usd, rating, requested_by_employee_id")
    .gte("created_at", since7),
  supabase.from("connections").select("name, schedule, last_run_at, last_run_status"),
  supabase.from("models").select("key, status, input_cost_per_mtok"),
  // `verdict` is dead — only the old, deleted full-sweep ever wrote it. Real
  // findings from the current watchlist checker live in `finding`. Kept in
  // step with the identical query in app/admin/page.tsx (see its comment).
  supabase
    .from("site_checks")
    .select("*", { count: "exact", head: true })
    .not("finding", "is", null)
    .neq("finding", "ok")
    .is("acknowledged_at", null),
  supabase.from("assistant_chats").select("chat_id", { count: "exact", head: true }).neq("status", "approved"),
  supabase.from("knowledge_documents").select("id, updated_at").is("deleted_at", null),
]);

// Machine traffic is excluded here for the same reason the Overview excludes
// it: counting eval runs as adoption reports roughly eight times the truth, in
// the flattering direction, on the one figure that decides whether this
// project succeeded.
const everything = recent ?? [];
const asked = everything.filter((c) => c.channel !== "api");
const askers = new Set(asked.map((c) => c.requested_by_employee_id).filter(Boolean));
const cost = everything
  .filter((c) => c.cost_usd != null)
  .reduce((n, c) => n + Number(c.cost_usd), 0);

const attention = [];

for (const c of connections ?? []) {
  if (c.last_run_status && c.last_run_status !== "ok" && c.last_run_status !== "success") {
    attention.push(`The ${c.name} sync last finished "${c.last_run_status}"`);
  } else if (c.schedule && c.schedule !== "manual" && c.last_run_at) {
    const days = (Date.now() - new Date(c.last_run_at).getTime()) / 86_400_000;
    if (days > 2) {
      attention.push(`${c.name} has not synced for ${Math.floor(days)} days, though it is scheduled`);
    }
  }
}

const unpriced = (models ?? []).filter((m) => m.status === "active" && m.input_cost_per_mtok == null);
if (unpriced.length) {
  attention.push(
    `${unpriced.length} active model${unpriced.length === 1 ? " has" : "s have"} no price set, so spend is under-reported`
  );
}

const unhappy = asked.filter((c) => c.rating === -1).length;
if (unhappy) {
  attention.push(`${unhappy} answer${unhappy === 1 ? " was" : "s were"} marked unhelpful this week`);
}

if (blockedChats) {
  attention.push(`${blockedChats} Lark group${blockedChats === 1 ? " is" : "s are"} waiting on approval`);
}

const stale = (knowledge ?? []).filter(
  (d) => (Date.now() - new Date(d.updated_at).getTime()) / 86_400_000 > 365
).length;
if (stale) {
  attention.push(`${stale} knowledge document${stale === 1 ? "" : "s"} untouched for over a year`);
}

if (!attention.length && !FORCE) {
  console.log("Nothing needs attention. Sending nothing, deliberately.");
  process.exit(0);
}

// ---- Render, from the template rather than from a literal here -------------
const { data: template } = await supabase
  .from("message_templates")
  .select("body, enabled")
  .eq("key", "daily_digest")
  .maybeSingle();

if (!template) {
  console.error("No daily_digest template. Sending nothing rather than inventing wording.");
  process.exit(1);
}
if (!template.enabled) {
  console.log("daily_digest is switched off. Nothing sent.");
  process.exit(0);
}

const { filled, missing } = fillTemplate(template.body, {
  date: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10),
  attention: attention.length
    ? attention.map((a) => `• ${a}`).join("\n")
    : "Nothing needs attention.",
  asked: asked.length,
  askers: askers.size,
  cost: `$${cost.toFixed(2)}`,
  unhealthy: unhealthySites ?? 0,
});
if (missing.length) console.error(`[digest] template wants values nobody supplied: ${missing.join(", ")}`);

const body = FORCE && !attention.length ? `${filled}\n\n_(forced: nothing actually needs attention)_` : filled;

if (DRY) {
  console.log("--- dry run, nothing sent ---\n");
  console.log(body);
  process.exit(0);
}

// ---- Send ------------------------------------------------------------------
const target = process.env.LARK_NOTIFY_OPEN_ID;
if (!target) {
  console.error("LARK_NOTIFY_OPEN_ID is not set; nothing to send to.");
  process.exit(1);
}

const tokenRes = await fetch("https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ app_id: process.env.LARK_APP_ID, app_secret: process.env.LARK_APP_SECRET }),
});
const tokenJson = await tokenRes.json();
if (!tokenJson.tenant_access_token) {
  console.error("Could not get a Lark token:", tokenJson);
  process.exit(1);
}

const sendRes = await fetch(
  "https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=open_id",
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenJson.tenant_access_token}`,
    },
    body: JSON.stringify({
      receive_id: target,
      msg_type: "text",
      content: JSON.stringify({ text: body }),
    }),
  }
);
const sendJson = await sendRes.json();
if (sendJson.code !== 0) {
  console.error("Lark refused the message:", sendJson);
  process.exit(1);
}

console.log(`Digest sent. ${attention.length} item${attention.length === 1 ? "" : "s"} needing attention.`);
