#!/usr/bin/env node
/**
 * MEASURE WHAT THE ANSWER CACHE WOULD ACTUALLY DO — 16.A.5.
 *
 * READ-ONLY. It writes nothing. `v2Client()` is imported from
 * corpus-measure.mjs rather than re-implemented, so there is exactly one place
 * that decides whether a script is pointed at v2.
 *
 *   node scripts/cache-measure.mjs          # human-readable
 *   node scripts/cache-measure.mjs --json
 *
 * ── WHY THIS EXISTS SEPARATELY FROM corpus-measure.mjs ──────────────────────
 *
 * `corpus:measure` answers "how many distinct questions are there". That is the
 * denominator for a CORPUS. A cache needs a different number: **how many asks
 * would have HIT**, which is not the same thing at all, because a hit requires
 * a previous ask by somebody holding the SAME capabilities. A question asked
 * once by ten people with ten different capability sets has a repeat factor of
 * 10x and a hit rate of zero.
 *
 * So this script replays the ledger through the real key: it groups by
 * (normalised question x capability set x agent x channel) and counts how many
 * asks were not the first in their group. That is the honest ceiling.
 *
 * ── AND IT REPORTS THE SPLIT THE KEY EXISTS FOR ─────────────────────────────
 *
 * 112 of 126 active people are on `staff`, which holds `renewals` and NOT
 * `client.money`. On 2026-08-24 `expiring_services` returned prices to every
 * one of them (16.A.9). A cache keyed on the question alone would let one
 * Money-capable ask re-serve that priced answer to 112 people who may not see
 * it — the same leak with a wider blast radius and no tool call to find it in.
 * The numbers behind that sentence are measured here rather than quoted.
 */
import { pathToFileURL } from "node:url";
import { loadEnvLocal, v2Client, selectAll, normaliseQuestion } from "./corpus-measure.mjs";
import { capabilityFingerprint, cacheKey } from "../lib/brain/answer-cache-key.ts";

/**
 * Every role's capability set, and every active person's role.
 *
 * NOTE ON WHAT THIS IS AND IS NOT: this is the ROLE-derived set, which is what
 * `employee_capabilities()` returns before per-person adjustments. It is
 * reported alongside the `employee_adjustments` row count so the reader knows
 * how much of the real answer it covers — today that table is empty, so the
 * role-derived set IS the resolved set, and this script says so rather than
 * leaving it to be assumed.
 */
async function loadCapabilityModel(sb) {
  // `name`, not `label` — 0029. The first version of this line asked for
  // `label` and PostgREST answered with an ERROR and a null `data`, which is
  // the trap CLAUDE.md records four times over: unchecked, it reads as an
  // empty roles table and this whole script would have reported zero roles and
  // zero capability split while appearing to have looked.
  const { data: roles, error: rolesErr } = await sb.from("roles").select("key, name");
  if (rolesErr) throw new Error(`select roles: ${rolesErr.message}`);

  const { data: rc, error: rcErr } = await sb
    .from("role_capabilities")
    .select("role_key, capability_key");
  if (rcErr) throw new Error(`select role_capabilities: ${rcErr.message}`);

  const { data: adjustments, error: adjErr } = await sb
    .from("employee_adjustments")
    .select("employee_id, capability_key, effect, channel_key");
  if (adjErr) throw new Error(`select employee_adjustments: ${adjErr.message}`);

  const employees = await selectAll(
    sb,
    "employees",
    "id, full_name, email, role_key, active, is_super_admin",
    "id"
  );

  const capsByRole = new Map();
  for (const r of rc) {
    if (!capsByRole.has(r.role_key)) capsByRole.set(r.role_key, new Set());
    capsByRole.get(r.role_key).add(r.capability_key);
  }

  return { roles: roles ?? [], capsByRole, adjustments: adjustments ?? [], employees };
}

/** The role-derived capability set for one employee id, as a sorted array. */
function capsFor(employeeId, employees, capsByRole) {
  const e = employees.find((x) => x.id === employeeId);
  if (!e) return null;
  return [...(capsByRole.get(e.role_key) ?? [])].sort();
}

export async function measureCache(sb) {
  const { roles, capsByRole, adjustments, employees } = await loadCapabilityModel(sb);

  const convs = await selectAll(
    sb,
    "ai_conversations",
    "id, channel, channel_key, source, question, assistant_key, requested_by_employee_id, " +
      "client_id, model_used, created_at"
  );

  const activeEmployees = employees.filter((e) => e.active);

  // ── THE SPLIT THE KEY EXISTS FOR ─────────────────────────────────────────
  const headcountByRole = new Map();
  for (const e of activeEmployees) {
    headcountByRole.set(e.role_key, (headcountByRole.get(e.role_key) ?? 0) + 1);
  }

  const roleRows = (roles.length ? roles.map((r) => r.key) : [...capsByRole.keys()])
    .map((key) => {
      const caps = [...(capsByRole.get(key) ?? [])].sort();
      return {
        role: key,
        activePeople: headcountByRole.get(key) ?? 0,
        capabilities: caps,
        hasMoney: caps.includes("client.money"),
        hasRenewals: caps.includes("renewals"),
        fingerprint: capabilityFingerprint(caps),
      };
    })
    .sort((a, b) => b.activePeople - a.activePeople);

  // Distinct FINGERPRINTS across active people, which is the number that
  // decides how much a capability-keyed cache costs in duplicated entries.
  const peoplePerFingerprint = new Map();
  for (const e of activeEmployees) {
    const fp = capabilityFingerprint([...(capsByRole.get(e.role_key) ?? [])]);
    const entry = peoplePerFingerprint.get(fp) ?? {
      fingerprint: fp,
      people: 0,
      roles: new Set(),
      capabilities: [...(capsByRole.get(e.role_key) ?? [])].sort(),
    };
    entry.people++;
    entry.roles.add(e.role_key);
    peoplePerFingerprint.set(fp, entry);
  }

  const moneyHolders = activeEmployees.filter((e) =>
    (capsByRole.get(e.role_key) ?? new Set()).has("client.money")
  );
  const renewalsNoMoney = activeEmployees.filter((e) => {
    const c = capsByRole.get(e.role_key) ?? new Set();
    return c.has("renewals") && !c.has("client.money");
  });

  // ── WHAT WOULD HAVE HIT ──────────────────────────────────────────────────
  //
  // Replayed in creation order. An ask HITS when an identical key has been
  // seen earlier in the same replay. That is the definition a real cache would
  // use, minus TTL and minus the cacheability filter, so it is a CEILING and is
  // labelled as one everywhere it is printed.
  const ordered = [...convs].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  const counters = {
    all: { asks: 0, keys: new Set(), hits: 0 },
    human: { asks: 0, keys: new Set(), hits: 0 },
    humanAndEval: { asks: 0, keys: new Set(), hits: 0 },
  };
  // The naive alternative the item warns about: question text only.
  const questionOnly = { asks: 0, keys: new Set(), hits: 0 };
  // Cross-capability collisions the naive key would have produced.
  const questionOnlyServedTo = new Map(); // qkey -> Set(fingerprint)

  const unresolvedAskers = { human: 0, other: 0 };

  for (const c of ordered) {
    const qkey = normaliseQuestion(c.question);
    if (!qkey) continue;

    const caps = c.requested_by_employee_id
      ? capsFor(c.requested_by_employee_id, employees, capsByRole)
      : null;

    // A machine caller resolves to ALL capabilities (access.ts). Recorded as
    // such rather than skipped: it is a real key a real cache would write.
    const effectiveCaps = caps ?? (c.requested_by_employee_id ? null : ["*service*"]);
    if (effectiveCaps === null) {
      if (c.source === "human") unresolvedAskers.human++;
      else unresolvedAskers.other++;
      continue;
    }

    const key = cacheKey({
      question: c.question,
      capabilities: effectiveCaps,
      assistantKey: c.assistant_key ?? "mira",
      channelKey: c.channel_key ?? c.channel ?? "unknown",
      clientIdHint: c.client_id ?? null,
      promptDigest: "replay",
    });

    const bump = (bucket) => {
      bucket.asks++;
      if (bucket.keys.has(key)) bucket.hits++;
      else bucket.keys.add(key);
    };

    bump(counters.all);
    if (c.source === "human") bump(counters.human);
    if (c.source === "human" || c.source === "eval") bump(counters.humanAndEval);

    questionOnly.asks++;
    if (questionOnly.keys.has(qkey)) questionOnly.hits++;
    else questionOnly.keys.add(qkey);
    const seen = questionOnlyServedTo.get(qkey) ?? {
      fingerprints: new Set(),
      money: false,
      noMoney: false,
      example: c.question,
    };
    seen.fingerprints.add(capabilityFingerprint(effectiveCaps));
    // The split that matters, tracked directly rather than inferred from the
    // fingerprint count: a question asked by BOTH someone who may see money and
    // someone who may not is a question a question-only key would have
    // cross-served across the exact boundary 16.A.9 found open on 2026-08-24.
    if (effectiveCaps.includes("client.money") || effectiveCaps.includes("*service*")) seen.money = true;
    else seen.noMoney = true;
    questionOnlyServedTo.set(qkey, seen);
  }

  // A question that more than one capability set has asked is a question the
  // question-only key would have cross-served. This is the concrete count
  // behind "a naive cache reintroduces the leak".
  const crossServed = [...questionOnlyServedTo.entries()]
    .filter(([, s]) => s.fingerprints.size > 1)
    .map(([qkey, s]) => ({
      question: qkey,
      fingerprints: s.fingerprints.size,
      // The one that is a LEAK rather than merely a duplicate.
      crossesMoney: s.money && s.noMoney,
    }))
    .sort((a, b) => Number(b.crossesMoney) - Number(a.crossesMoney) || b.fingerprints - a.fingerprints);

  return {
    measuredAt: new Date().toISOString(),
    rows: convs.length,
    distinctNormalised: new Set(
      convs.map((c) => normaliseQuestion(c.question)).filter(Boolean)
    ).size,
    bySource: convs.reduce((m, c) => ({ ...m, [c.source]: (m[c.source] ?? 0) + 1 }), {}),
    activePeople: activeEmployees.length,
    totalPeople: employees.length,
    employeeAdjustmentRows: adjustments.length,
    roles: roleRows,
    fingerprints: [...peoplePerFingerprint.values()]
      .map((f) => ({ ...f, roles: [...f.roles].sort() }))
      .sort((a, b) => b.people - a.people),
    moneyHolders: moneyHolders.length,
    renewalsWithoutMoney: renewalsNoMoney.length,
    ceilings: {
      allTraffic: { ...counters.all, keys: counters.all.keys.size },
      humanOnly: { ...counters.human, keys: counters.human.keys.size },
      humanAndEval: { ...counters.humanAndEval, keys: counters.humanAndEval.keys.size },
      questionOnlyKey: { ...questionOnly, keys: questionOnly.keys.size },
    },
    crossServedQuestions: crossServed.length,
    crossServedAcrossMoney: crossServed.filter((q) => q.crossesMoney).length,
    crossServedTop: crossServed.slice(0, 12),
    unresolvedAskers,
  };
}

async function main() {
  const sb = v2Client(loadEnvLocal());
  const m = await measureCache(sb);

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
  const line = (k, v) => console.log(`  ${String(k).padEnd(46)} ${v}`);

  console.log(`\nANSWER CACHE — what it would actually do, measured ${m.measuredAt}\n`);

  console.log("POPULATION");
  line("ai_conversations rows", m.rows);
  line("distinct normalised questions", m.distinctNormalised);
  line("repeat factor (rows / distinct)", `${(m.rows / Math.max(1, m.distinctNormalised)).toFixed(2)}x`);
  for (const [k, n] of Object.entries(m.bySource).sort((a, b) => b[1] - a[1])) {
    line(`  source = ${k}`, `${n}  (${pct(n, m.rows)})`);
  }
  console.log("");

  console.log("THE CAPABILITY SPLIT — why the key is not the question alone");
  line("active people", `${m.activePeople} of ${m.totalPeople}`);
  line("employee_adjustments rows", `${m.employeeAdjustmentRows}  ${m.employeeAdjustmentRows === 0 ? "(role set IS the resolved set today)" : "(role set is NOT the whole story)"}`);
  line("active people holding client.money", m.moneyHolders);
  line("active people with renewals and NO money", m.renewalsWithoutMoney);
  console.log("");
  console.log("  ROLE                  people  money  renewals  capabilities");
  for (const r of m.roles) {
    console.log(
      `  ${r.role.padEnd(20)} ${String(r.activePeople).padStart(6)}  ${r.hasMoney ? " yes " : " NO  "}  ${r.hasRenewals ? "  yes   " : "  no    "}  ${r.capabilities.join(",") || "(none)"}`
    );
  }
  console.log("");
  console.log(`  DISTINCT CAPABILITY FINGERPRINTS ACROSS ACTIVE PEOPLE: ${m.fingerprints.length}`);
  for (const f of m.fingerprints) {
    console.log(
      `    ${String(f.people).padStart(4)} people  ${f.fingerprint.slice(0, 12)}  [${f.roles.join(", ")}]  ${f.capabilities.join(",") || "(none)"}`
    );
  }
  console.log("");

  console.log("HIT CEILING — replayed through the real key (no TTL, no cacheability filter)");
  const c = m.ceilings;
  line("all traffic: asks / distinct keys / hits", `${c.allTraffic.asks} / ${c.allTraffic.keys} / ${c.allTraffic.hits}  (${pct(c.allTraffic.hits, c.allTraffic.asks)})`);
  line("human only", `${c.humanOnly.asks} / ${c.humanOnly.keys} / ${c.humanOnly.hits}  (${pct(c.humanOnly.hits, c.humanOnly.asks)})`);
  line("human + eval", `${c.humanAndEval.asks} / ${c.humanAndEval.keys} / ${c.humanAndEval.hits}  (${pct(c.humanAndEval.hits, c.humanAndEval.asks)})`);
  line("QUESTION-ONLY key (the unsafe one)", `${c.questionOnlyKey.asks} / ${c.questionOnlyKey.keys} / ${c.questionOnlyKey.hits}  (${pct(c.questionOnlyKey.hits, c.questionOnlyKey.asks)})`);
  console.log("");

  console.log("WHAT THE QUESTION-ONLY KEY WOULD HAVE CROSS-SERVED");
  line("questions asked under >1 capability fingerprint", m.crossServedQuestions);
  line("  of those, ACROSS THE MONEY BOUNDARY", `${m.crossServedAcrossMoney}   <- these are leaks, not duplicates`);
  for (const q of m.crossServedTop) {
    console.log(
      `    ${q.crossesMoney ? "MONEY-CROSS" : "           "}  ${String(q.fingerprints).padStart(2)} fp  ${q.question.slice(0, 72)}`
    );
  }
  console.log("");
  line("asks whose employee row is gone (skipped)", `${m.unresolvedAskers.human} human, ${m.unresolvedAskers.other} other`);
  console.log("");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
