/**
 * The Monday adoption review — roadmap §11.2 and §11.3.
 *
 *   node scripts/send-adoption-review.mjs [--dry-run]
 *
 * ── WHY THIS EXISTS WHEN THE OVERVIEW ALREADY COUNTS PEOPLE ────────────────
 *
 * `/admin` shows distinct askers this week against active staff, with a
 * week-on-week arrow. Good, and it has been right the whole time. What it
 * cannot do is be read by someone who does not open it.
 *
 * Measured on 2026-09-01, thirty days after whitelist mode went live: **4
 * distinct people have ever asked MIRA anything**, 2 of them in the last
 * seven days, against 126 whitelisted staff. 128 questions in total. Nobody saw that figure for a
 * month, because seeing it required opening a page to look at a number that
 * gives no sign of needing attention.
 *
 * ── IT ALWAYS SENDS, AND THAT IS THE ONE REAL DESIGN DECISION HERE ─────────
 *
 * `send-digest.mjs` is deliberately silent when nothing is wrong, and its
 * header explains why: a daily all-clear trains the reader to archive it
 * unread, and then the one that matters is archived unread too. That rule is
 * right for FAULTS and wrong for a TREND.
 *
 * A fault announces itself. A trend does not: the week adoption falls is a
 * week with nothing broken to report, so an exception-based adoption message
 * would go quiet exactly when it has something to say. Worse, "no news" and
 * "nobody used it" would look identical in the inbox.
 *
 * So this sends every Monday whether the news is good or bad, and it is
 * short enough to read in ten seconds. It is a review, not an alert.
 *
 * ── WHAT IT DELIBERATELY DOES NOT DO ──────────────────────────────────────
 *
 * It does not repeat the daily digest. That covers faults — stale syncs,
 * unhealthy sites, blocked chats. This covers reach and what MIRA failed to
 * answer, which nothing pushes today.
 *
 * It does not name individuals as non-users. "Who has not asked" is a
 * management question about 122 colleagues and not one a bot should put in
 * writing every Monday. Reach is reported as a count.
 */
import { createClient } from "@supabase/supabase-js";

const DRY = process.argv.includes("--dry-run");

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });

const DAY = 86_400_000;
const now = Date.now();
const since7 = new Date(now - 7 * DAY).toISOString();
const since14 = new Date(now - 14 * DAY).toISOString();

/**
 * Explicit .range() pagination, always. A plain .select() stops silently at
 * 1,000 rows (PostgREST's default), and this script's whole job is counting —
 * a cap would understate reach without any sign that it had.
 */
async function fetchAll(table, columns, apply) {
  const PAGE = 1000;
  const out = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(table).select(columns).range(from, from + PAGE - 1);
    if (apply) q = apply(q);
    const { data, error } = await q;
    // Destructured and checked, because PostgREST answers a bad column name
    // with an ERROR and a null body, which reads exactly like "no rows".
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
}

const [conversations, staff, settings, caps] = await Promise.all([
  fetchAll(
    "ai_conversations",
    // `id` is load-bearing, not padding: the dead-end join below matches
    // conversations by id, and selecting without it made every lookup miss
    // silently and report "no dead ends" — the flattering direction again.
    "id, created_at, source, requested_by_employee_id, rating, question, cost_usd",
    (q) => q.gte("created_at", since14)
  ),
  fetchAll("employees", "id, active", (q) => q.eq("active", true)),
  fetchAll("settings", "key, value", (q) =>
    q.in("key", ["BRAIN_ADOPTION_TARGET_PEOPLE", "BRAIN_ADOPTION_TARGET_QUESTIONS"])
  ),
  fetchAll("assistants", "key, spend_cap_usd, spend_cap_action", (q) => q.eq("key", "mira")),
]);
const capRow = caps[0] ?? null;

/**
 * A target that cannot be parsed is REPORTED, never silently defaulted.
 * 0190's own check forbids a non-numeric value, so reaching this branch means
 * something wrote past that guard — and quietly substituting a number would
 * turn a broken control into an invisible one, which is the exact shape this
 * project keeps paying for.
 */
const readTarget = (k) => {
  const raw = settings.find((s) => s.key === k)?.value;
  if (raw == null) return { n: null, why: "not set" };
  if (!/^\d+$/.test(String(raw).trim())) return { n: null, why: `unreadable ("${raw}")` };
  return { n: Number(raw), why: null };
};
const targetPeople = readTarget("BRAIN_ADOPTION_TARGET_PEOPLE");
const targetQuestions = readTarget("BRAIN_ADOPTION_TARGET_QUESTIONS");

// Machine traffic excluded, for the reason the Overview and the daily digest
// both exclude it: eval runs counted as adoption overstate it roughly
// eightfold, on the single figure that decides whether this project worked.
// `source`, NOT the channel. Corrected 2026-09-01 after the first measurement
// of this figure used `channel_key !== "mira-api"` as a proxy and counted 308
// questions where there are 128: the eval suite also runs THROUGH the Lark
// door, so 170 of those were `source = eval` on `mira-lark`. A proxy for a
// property that has its own column is how the overstatement this comment warns
// about gets rebuilt by the code meant to prevent it.
const human = conversations.filter((c) => c.source === "human");
const thisWeek = human.filter((c) => c.created_at >= since7);
const lastWeek = human.filter((c) => c.created_at < since7);

const peopleIn = (rows) => new Set(rows.map((c) => c.requested_by_employee_id).filter(Boolean));
const peopleNow = peopleIn(thisWeek);
const peopleBefore = peopleIn(lastWeek);
const newcomers = [...peopleNow].filter((id) => !peopleBefore.has(id));

const rated = thisWeek.filter((c) => c.rating != null).length;
const negative = thisWeek.filter((c) => c.rating === "down" || c.rating === -1 || c.rating === false).length;

/**
 * What MIRA could not ground, this week. The signal that works from day one
 * and needs nobody to press anything — a search that found nothing is a
 * failure whether or not anyone said so.
 *
 * Counted from tool_calls rather than from ratings, because with 2 ratings in
 * 128 answers the rating channel cannot yet carry this.
 */
let deadEnds = [];
try {
  const calls = await fetchAll("tool_calls", "tool_name, result_rows, created_at, conversation_id", (q) =>
    q.gte("created_at", since7).eq("tool_name", "search_clients").eq("result_rows", 0)
  );
  const ids = new Set(calls.map((c) => c.conversation_id).filter(Boolean));
  deadEnds = human.filter((c) => ids.has(c.id));
} catch (err) {
  // Reported, not swallowed: "no dead ends" and "could not read dead ends"
  // are different facts and must not print the same way.
  deadEnds = null;
  console.error("dead-end lookup failed:", err.message);
}

// ---- Compose ---------------------------------------------------------------
const pct = (n, of) => (of > 0 ? Math.round((n / of) * 100) : 0);
const verdict = (actual, target) => {
  if (target.n == null) return `target ${target.why}`;
  if (target.n === 0) return "no target set";
  return actual >= target.n ? `on target (${target.n})` : `${target.n - actual} short of ${target.n}`;
};

const lines = [
  "📊 MIRA — weekly adoption review",
  "",
  `People who asked:  ${peopleNow.size} of ${staff.length} staff  —  ${verdict(peopleNow.size, targetPeople)}`,
  `Questions asked:   ${thisWeek.length}  —  ${verdict(thisWeek.length, targetQuestions)}`,
  `Last week:         ${peopleBefore.size} ${peopleBefore.size === 1 ? "person" : "people"}, ${lastWeek.length} questions`,
];

if (newcomers.length) {
  lines.push(`New this week:     ${newcomers.length} ${newcomers.length === 1 ? "person" : "people"} asked for the first time`);
}

lines.push("");
lines.push(
  rated > 0
    ? `Rated: ${rated} of ${thisWeek.length} answers${negative ? `, ${negative} negative` : ""}`
    : `Rated: none of ${thisWeek.length} answers — the quality signal is still empty`
);

if (deadEnds === null) {
  lines.push("Could not ground: UNMEASURED — the dead-end lookup failed, see the job log");
} else if (deadEnds.length) {
  lines.push(`Could not ground: ${deadEnds.length} question${deadEnds.length === 1 ? "" : "s"} where the client search found nothing`);
  for (const c of deadEnds.slice(0, 3)) {
    lines.push(`   • ${String(c.question ?? "").slice(0, 90)}`);
  }
} else {
  lines.push("Could not ground: none — every client search returned something");
}

// The one interpretation this message is allowed to make, and only in the
// state where it is unambiguous. Below roughly a tenth of the staff, the
// problem is not answer quality and saying so stops the reader optimising the
// wrong thing.
if (staff.length > 0 && peopleNow.size <= Math.max(2, Math.floor(staff.length * 0.05))) {
  lines.push("");
  lines.push(
    `Reach is ${pct(peopleNow.size, staff.length)}% of staff. At this level the limit is who knows MIRA exists, not how good the answers are.`
  );
}

/**
 * ── WHAT IT COST, BECAUSE NOTHING ELSE SAYS SO ─────────────────────────────
 *
 * Added 2026-09-01 after a day when **$46.28 was spent and nobody noticed** —
 * 46% of the $100 daily cap, almost all of it machine traffic from tooling.
 * The daily digest reports faults and the Overview shows cost on a page; both
 * were working, and neither told anyone.
 *
 * Reported as a WEEKLY TOTAL with the worst single day beside it, not as an
 * average. An average hides the day that nearly tripped the cap, which is the
 * only day that mattered — the same reason latency is quoted at p90 here and
 * not as a mean.
 *
 * Machine and eval traffic is counted IN this figure, unlike every other line
 * in this message. That is deliberate and is the point: adoption is a question
 * about people, but the bill is not. `limits.ts` counts every call against the
 * same cap, so a report that excluded tooling would understate the number that
 * can switch MIRA off.
 */
const allWeek = conversations.filter((c) => c.created_at >= since7);
const weekSpend = allWeek.reduce((n, c) => n + Number(c.cost_usd ?? 0), 0);
const spendByDay = {};
for (const c of allWeek) {
  const d = new Date(new Date(c.created_at).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  spendByDay[d] = (spendByDay[d] ?? 0) + Number(c.cost_usd ?? 0);
}
const worst = Object.entries(spendByDay).sort((a, b) => b[1] - a[1])[0];
lines.push(
  `Spend: $${weekSpend.toFixed(2)} this week, all traffic` +
    (worst ? ` — worst day $${worst[1].toFixed(2)} (${worst[0]})` : "")
);
if (capRow?.spend_cap_usd != null && worst) {
  const cap = Number(capRow.spend_cap_usd);
  const pct = Math.round((worst[1] / cap) * 100);
  if (pct >= 50) {
    lines.push(
      `   That worst day was ${pct}% of the $${cap.toFixed(0)} daily cap` +
        (capRow.spend_cap_action === "refuse" ? ", which refuses real questions when crossed." : ".")
    );
  }
}

lines.push("");
lines.push("Detail: /admin  ·  what it failed to answer: /admin/platform/quality");

const body = lines.join("\n");

if (DRY) {
  console.log(body);
  console.log("\n(dry run — nothing sent)");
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

const sendRes = await fetch("https://open.larksuite.com/open-apis/im/v1/messages?receive_id_type=open_id", {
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
});
const sendJson = await sendRes.json();
if (sendJson.code !== 0) {
  console.error("Lark refused the message:", sendJson);
  process.exit(1);
}

console.log(`Adoption review sent. ${peopleNow.size} people, ${thisWeek.length} questions.`);
