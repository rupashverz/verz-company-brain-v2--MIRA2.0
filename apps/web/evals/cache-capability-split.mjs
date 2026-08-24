#!/usr/bin/env node
/**
 * THE ANSWER CACHE MUST NOT SERVE A REDACTED ANSWER TO DIFFERENT RIGHTS.
 * ROADMAP 16.A.5.
 *
 *   node evals/cache-capability-split.mjs
 *   node evals/cache-capability-split.mjs --seed=question-only-key
 *   node evals/cache-capability-split.mjs --seed=raw-caps-key
 *   node evals/cache-capability-split.mjs --seed=cache-everything
 *
 * ── WHAT THIS SUITE IS FOR, AND THE FAILURE IT REFUSES TO HAVE ──────────────
 *
 * The sentence the item is judged on is *"so a redacted answer can never be
 * served to someone with different rights"*. A suite that exercises that with
 * two askers who happen to hold the SAME rights has proved nothing and will
 * report green — the CP8 failure, an empty row corroborating.
 *
 * So the capability split is proved from the LIVE DIRECTORY, through the same
 * `employee_capabilities()` resolver `/api/brain/ask` uses, and the suite
 * **first proves the two askers actually differ on `client.money`**. If they do
 * not, it exits NOT_EXERCISED (2) rather than PASS. Measured today: 112 of 126
 * active people are on `staff` (renewals, no money) and 9 hold money, so the
 * split is real and reproducible.
 *
 * ── THREE SEEDED DEFECTS, EACH THE DESIGN MISTAKE IT GUARDS ─────────────────
 *
 *   --seed=question-only-key   the naive cache the item warns about: key on the
 *                              question alone. The split test must catch a
 *                              money answer reaching a non-money asker.
 *   --seed=raw-caps-key        capabilities in the key but NOT canonicalised,
 *                              so two orderings of one set make two keys.
 *   --seed=cache-everything    the tool gate removed, so `expiring_services`
 *                              becomes cacheable.
 *
 * Each must exit 1. A suite whose failure mode has never been watched is a
 * suite nobody has tested.
 *
 * ── EXIT CODES ──────────────────────────────────────────────────────────────
 *
 *   0  every check ran and passed
 *   1  at least one check FAILED
 *   2  NOT_EXERCISED — the pure checks passed but the live half could not run
 *      (0115 not applied yet, or the directory does not offer two askers who
 *      differ). NOT a pass. `corpus_runs.verdict` has the same third value for
 *      the same reason.
 *
 * ── IT WRITES, AND ONLY TO ITS OWN TABLE ────────────────────────────────────
 *
 * Rows go into `answer_cache` and nowhere else, under a question text prefixed
 * `[eval:cache-capability-split]` so they cannot collide with a real entry, and
 * every key created is deleted in a `finally`. The target is asserted by
 * `v2Client()`, imported from `scripts/corpus-measure.mjs` rather than copied —
 * one implementation of "is this v2", which every writer here shares.
 */
import { createClient } from "@supabase/supabase-js";
import {
  loadEnvLocal,
  v2Client,
  selectAll,
  normaliseQuestion as originalNormalise,
} from "../scripts/corpus-measure.mjs";
import {
  normaliseQuestion,
  canonicalCapabilities,
  capabilityFingerprint,
  cacheKey,
  ANSWER_CACHE_KEY_VERSION,
} from "../lib/brain/answer-cache-key.ts";
import {
  cacheEligibility,
  isCacheEnabled,
  resolveAddress,
  lookupAnswer,
  storeAnswer,
  TIME_SENSITIVE_TOOLS,
  CACHE_HIT_MODEL,
} from "../lib/brain/answer-cache.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const SEED = (process.argv.find((a) => a.startsWith("--seed=")) ?? "").slice(7);

let passed = 0;
let failed = 0;
let notExercised = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function skip(name, why) {
  notExercised++;
  console.log("  ----  " + name + " — NOT EXERCISED: " + why);
}
function section(t) {
  console.log("\n" + t);
}

/**
 * The key builder under test, with the seeds applied.
 *
 * The seeds live HERE and never in production code. A `--seed` flag that flips
 * a branch inside `answer-cache-key.ts` would mean the shipped module knows
 * what a test is, and the thing being proved would be a code path nobody runs.
 */
function keyUnderTest(input) {
  if (SEED === "question-only-key") {
    // The design the item exists to refuse: the question and nothing else.
    return createHash("sha256").update(normaliseQuestion(input.question), "utf8").digest("hex");
  }
  if (SEED === "raw-caps-key") {
    // Capabilities present but taken as given — no sort, no dedupe, no trim.
    return createHash("sha256")
      .update(normaliseQuestion(input.question) + "|" + [...input.capabilities].join(","), "utf8")
      .digest("hex");
  }
  return cacheKey(input);
}

function eligibilityUnderTest(input) {
  if (SEED === "cache-everything") {
    return { cacheable: Boolean(input.answer && input.answer.trim()), reason: "ok", toolsUsed: input.trace.map((t) => t.toolName) };
  }
  return cacheEligibility(input);
}

const BASE = {
  assistantKey: "mira",
  channelKey: "mira-web",
  clientIdHint: null,
  promptDigest: "d".repeat(64),
};

/* ═══════════════════════════════════════════════════════════════════════════
 * PHASE 1 — PURE. No database. Runs everywhere, including CI with no creds.
 * ═══════════════════════════════════════════════════════════════════════════ */

function phasePure() {
  section("1. NORMALISER PARITY — one fold, two files, proven equal");

  // The adversarial set. Each entry is a spelling that a naive fold gets wrong,
  // and each is drawn from something this repo has actually hit.
  const FIXTURES = [
    "When does abc.com expire?",
    "when does abc.com expire",
    "WHEN DOES ABC.COM EXPIRE",
    "  when   does  abc.com   expire  ",
    // Full-width question mark: Lark's IME sends this from some keyboards.
    "when does abc.com expire？",
    // Ideographic full stop.
    "tell me about snm。",
    "tell me about snm.",
    "tell me about snm!!!",
    // Internal punctuation must SURVIVE — "abc.com" must not become "abccom".
    "contact person of [pactrims.org](http://pactrims.org/)?",
    // Non-breaking space, which \s does match in JS.
    "who are you?",
    // NFKC folds these to ASCII.
    "ｗｈｏ ａｒｅ ｙｏｕ？",
    "",
    "   ",
    "?",
    "CareCorner",
    "Care Corner",
  ];

  let mismatches = 0;
  for (const f of FIXTURES) {
    if (normaliseQuestion(f) !== originalNormalise(f)) {
      mismatches++;
      console.log(
        `        mismatch on ${JSON.stringify(f)}: mine=${JSON.stringify(normaliseQuestion(f))} original=${JSON.stringify(originalNormalise(f))}`
      );
    }
  }
  check(
    `normaliseQuestion agrees with scripts/corpus-measure.mjs on ${FIXTURES.length} adversarial spellings`,
    mismatches === 0,
    `${mismatches} disagreed`
  );

  // The properties the fold must have, asserted rather than assumed.
  check("full-width ？ folds onto ?", normaliseQuestion("x？") === normaliseQuestion("x?"));
  check("internal dots survive", normaliseQuestion("abc.com expire") === "abc.com expire");
  check(
    "trailing terminal punctuation is dropped, internal is not",
    normaliseQuestion("is abc.com up?") === "is abc.com up"
  );
  check("case and whitespace fold", normaliseQuestion("  A   B  ") === "a b");

  section("2. CANONICALISATION — two identical sets cannot make two keys");

  const CAPS = ["renewals", "client.records", "tickets", "knowledge"];
  const variants = [
    CAPS,
    [...CAPS].reverse(),
    [...CAPS, "renewals"], // duplicate
    CAPS.map((c) => c.toUpperCase()),
    CAPS.map((c) => ` ${c} `), // spaces
    CAPS.map((c) => `${c}\r`), // PowerShell's carriage return
    CAPS.map((c) => `\n${c}\n`), // newline — JS .trim() removes it, btrim() would not
    new Set(CAPS),
  ];

  const keys = new Set(
    variants.map((v) => keyUnderTest({ ...BASE, question: "when does abc.com expire?", capabilities: v }))
  );
  check(
    `8 spellings of one capability set produce ONE key (order, dupes, case, spaces, \\r, \\n, Set)`,
    keys.size === 1,
    `produced ${keys.size} keys`
  );

  const fps = new Set(variants.map((v) => capabilityFingerprint(v)));
  check("...and ONE fingerprint", fps.size === 1, `produced ${fps.size} fingerprints`);

  check(
    "canonical form is sorted, deduped, lowercased",
    JSON.stringify(canonicalCapabilities([" Renewals\r", "renewals", "TICKETS"])) ===
      JSON.stringify(["renewals", "tickets"])
  );

  check(
    "an unknown capability is KEPT, never filtered against an allowlist",
    canonicalCapabilities(["renewals", "some.future.capability"]).includes("some.future.capability")
  );

  // Different rights, different key. The whole item, at its smallest.
  const staffCaps = ["client.records", "knowledge", "renewals", "tickets"];
  const moneyCaps = [...staffCaps, "client.money", "portfolio"];
  const q = "what is the contract value for beautylanguage.com?";
  const kStaff = keyUnderTest({ ...BASE, question: q, capabilities: staffCaps });
  const kMoney = keyUnderTest({ ...BASE, question: q, capabilities: moneyCaps });
  check(
    "the SAME question under staff vs money rights produces TWO keys",
    kStaff !== kMoney,
    "one key — a money answer would be served to staff"
  );

  check(
    "an absent capability set THROWS rather than keying as 'no rights'",
    (() => {
      try {
        cacheKey({ ...BASE, question: q, capabilities: undefined });
        return false;
      } catch {
        return true;
      }
    })()
  );

  // Injection: a value must not be able to impersonate a field boundary.
  const kA = cacheKey({ ...BASE, question: 'a", "caps": "x', capabilities: staffCaps });
  const kB = cacheKey({ ...BASE, question: "a", capabilities: staffCaps });
  check("a question cannot forge a field separator", kA !== kB);

  // Every other key component must actually split.
  const base = { ...BASE, question: q, capabilities: staffCaps };
  check("agent splits the key", cacheKey(base) !== cacheKey({ ...base, assistantKey: "other" }));
  check("channel splits the key", cacheKey(base) !== cacheKey({ ...base, channelKey: "mira-lark" }));
  check(
    "client hint splits the key",
    cacheKey(base) !== cacheKey({ ...base, clientIdHint: "00000000-0000-0000-0000-000000000001" })
  );
  check("prompt digest splits the key", cacheKey(base) !== cacheKey({ ...base, promptDigest: "e".repeat(64) }));
  check(
    "key version splits the key",
    cacheKey(base) !== cacheKey({ ...base, keyVersion: ANSWER_CACHE_KEY_VERSION + 1 })
  );

  section("3. WHAT IS NOT CACHEABLE");

  const ok = (toolName, rows = 3) => ({ toolName, ok: true, resultRows: rows });
  const person = {
    isServiceCaller: false,
    turnSource: "human",
    capabilities: staffCaps,
    answer: "Their hosting expires on 18 Oct 2026.",
  };

  check("a clean client_360 turn IS cacheable", eligibilityUnderTest({ ...person, trace: [ok("client_360")] }).cacheable);

  for (const t of TIME_SENSITIVE_TOOLS) {
    const e = eligibilityUnderTest({ ...person, trace: [ok("client_360"), ok(t)] });
    check(`a turn touching ${t} is NOT cacheable`, !e.cacheable, `reason=${e.reason}`);
  }

  check(
    "a zero-row tool call makes the turn uncacheable (the CareCorner dead end)",
    !cacheEligibility({ ...person, trace: [ok("search_clients", 0)] }).cacheable
  );
  check(
    "an errored tool call makes the turn uncacheable",
    !cacheEligibility({ ...person, trace: [{ toolName: "client_360", ok: false, resultRows: null }] }).cacheable
  );
  check("a turn with NO tool call is not cacheable", !cacheEligibility({ ...person, trace: [] }).cacheable);
  check("an empty answer is not cacheable", !cacheEligibility({ ...person, answer: "   ", trace: [ok("client_360")] }).cacheable);
  check(
    "a SERVICE CALLER is never cacheable (its answer is unredacted)",
    !cacheEligibility({ ...person, isServiceCaller: true, trace: [ok("client_360")] }).cacheable
  );
  check(
    "source=eval is never cacheable (caching the suite makes the suite measure the cache)",
    !cacheEligibility({ ...person, turnSource: "eval", trace: [ok("client_360")] }).cacheable
  );
  check(
    "a turn with no resolved person is not cacheable",
    !cacheEligibility({ ...person, turnSource: "machine", trace: [ok("client_360")] }).cacheable
  );
  check(
    "absent capabilities are refused, not defaulted to empty",
    !cacheEligibility({ ...person, capabilities: undefined, trace: [ok("client_360")] }).cacheable
  );

  // The time-sensitive list must name tools that exist. A rename would
  // otherwise empty the gate silently — which is the shape of every "a control
  // that looks configured and is not" bug in CLAUDE.md.
  //
  // Read as TEXT rather than imported: lib/brain/tools.ts is full of `@/`
  // aliases and importing it would break `npm run check:eval-imports`.
  let toolsSrc = "";
  try {
    toolsSrc = readFileSync(new URL("../lib/brain/tools.ts", import.meta.url), "utf8");
  } catch {
    /* handled below */
  }
  check("TIME_SENSITIVE_TOOLS is not empty", TIME_SENSITIVE_TOOLS.length > 0);
  if (toolsSrc) {
    for (const t of TIME_SENSITIVE_TOOLS) {
      check(`${t} still exists in brainTools`, toolsSrc.includes(`name: "${t}"`), "renamed or removed — the gate is now open");
    }
  } else {
    skip("time-sensitive tools still exist", "could not read lib/brain/tools.ts");
  }

  section("4. THE FLAG DEFAULTS OFF");
  check("absent reads as off", !isCacheEnabled(undefined) && !isCacheEnabled(null) && !isCacheEnabled(""));
  check("an unrecognised value reads as OFF, never on", !isCacheEnabled("yes please") && !isCacheEnabled("maybe"));
  check("on / true / 1 read as on", isCacheEnabled("on") && isCacheEnabled("TRUE") && isCacheEnabled(" 1 "));
}

/* ═══════════════════════════════════════════════════════════════════════════
 * PHASE 2 — LIVE. Real directory, real resolver, real table.
 * ═══════════════════════════════════════════════════════════════════════════ */

const EVAL_PREFIX = "[eval:cache-capability-split]";
const createdKeys = [];

async function tableIsThere(sb) {
  const { error } = await sb.from("answer_cache").select("key").limit(1);
  return !error;
}

/** The resolved capability list for one employee, from the REAL resolver. */
async function resolveCaps(sb, employeeId, channelKey) {
  const { data, error } = await sb.rpc("employee_capabilities", {
    p_employee_id: employeeId,
    p_channel_key: channelKey,
  });
  if (error) throw new Error(`employee_capabilities: ${error.message}`);
  return (data ?? []).map((r) => r.capability_key);
}

/**
 * PHASE 2a — THE REAL DIRECTORY. Needs the live database but NOT 0115.
 *
 * Split out from the table round trip deliberately. The claim "a redacted
 * answer can never be served to someone with different rights" rests on two
 * separable facts: that two REAL people resolve to different capability sets,
 * and that different capability sets produce different keys. Both are provable
 * today, against the same `employee_capabilities()` resolver `/api/brain/ask`
 * calls — and neither needs the cache table to exist.
 *
 * Keeping them here rather than behind the table check means the split is
 * PROVEN rather than pending on the day this lands, and only the round trip
 * waits for the coordinator to apply the migration.
 */
async function phaseDirectory(sb) {
  // ── Normaliser parity over EVERY distinct question in the live ledger ────
  section("5. NORMALISER PARITY OVER THE LIVE LEDGER");
  try {
    const convs = await selectAll(sb, "ai_conversations", "id, question", "created_at");
    const distinct = [...new Set(convs.map((c) => c.question))];
    let bad = 0;
    for (const qq of distinct) if (normaliseQuestion(qq) !== originalNormalise(qq)) bad++;
    check(
      `the two normalisers agree on all ${distinct.length} distinct question texts on record`,
      bad === 0,
      `${bad} disagreed`
    );
  } catch (e) {
    check("could read ai_conversations", false, String(e));
  }

  // ── THE SPLIT, ON REAL PEOPLE ────────────────────────────────────────────
  section("6. THE CAPABILITY SPLIT, ON REAL PEOPLE AND THE REAL RESOLVER");

  const employees = await selectAll(
    sb,
    "employees",
    "id, full_name, email, role_key, active",
    "id"
  );
  const { data: rc, error: rcErr } = await sb.from("role_capabilities").select("role_key, capability_key");
  if (rcErr) throw new Error(`role_capabilities: ${rcErr.message}`);
  const moneyRoles = new Set(rc.filter((r) => r.capability_key === "client.money").map((r) => r.role_key));

  // Deterministic picks — never `.limit(1)` on an unordered query, which is
  // how a fixture silently changes between runs.
  const active = employees.filter((e) => e.active).sort((a, b) => a.id.localeCompare(b.id));
  const moneyPerson = active.find((e) => moneyRoles.has(e.role_key));
  const plainPerson = active.find((e) => !moneyRoles.has(e.role_key) && e.role_key === "staff");

  if (!moneyPerson || !plainPerson) {
    skip("two askers with different rights exist", "the directory does not offer both");
    return null;
  }

  const capsMoney = await resolveCaps(sb, moneyPerson.id, "mira-web");
  const capsPlain = await resolveCaps(sb, plainPerson.id, "mira-web");

  console.log(`        money asker: ${moneyPerson.full_name} [${moneyPerson.role_key}] -> ${capsMoney.sort().join(",")}`);
  console.log(`        plain asker: ${plainPerson.full_name} [${plainPerson.role_key}] -> ${capsPlain.sort().join(",")}`);

  // CP8 — an empty row cannot corroborate. If the two askers hold the same
  // rights, everything below would pass while proving nothing.
  const reallyDiffer =
    capsMoney.includes("client.money") &&
    !capsPlain.includes("client.money") &&
    capabilityFingerprint(capsMoney) !== capabilityFingerprint(capsPlain);
  if (!reallyDiffer) {
    skip(
      "the two askers genuinely differ on client.money",
      "they do not — this suite would pass vacuously (CP8)"
    );
    return null;
  }
  check("the two askers genuinely differ on client.money (CP8 guard)", true);

  // Two addresses for ONE question.
  const QUESTION = `${EVAL_PREFIX} what is the contract value for beautylanguage.com?`;
  const PRICED = "Beauty Language's maintenance contract value is SGD 4,800 and 6 of 10 service-credit hours remain.";
  const REDACTED =
    "Beauty Language has 6 of 10 service-credit hours remaining. Commercial values have been removed from " +
    "this result because you do not hold the Money capability.";

  const addrMoney = resolveAddress({
    question: QUESTION,
    capabilities: capsMoney,
    assistantKey: "mira",
    channelKey: "mira-web",
    clientIdHint: null,
    systemPrompt: "SYSTEM PROMPT UNDER TEST",
  });
  const addrPlain = resolveAddress({
    question: QUESTION,
    capabilities: capsPlain,
    assistantKey: "mira",
    channelKey: "mira-web",
    clientIdHint: null,
    systemPrompt: "SYSTEM PROMPT UNDER TEST",
  });

  // Apply the seed to the ADDRESS, so --seed=question-only-key really does
  // collapse the two into one.
  if (SEED === "question-only-key" || SEED === "raw-caps-key") {
    addrMoney.key = keyUnderTest({ ...BASE, question: QUESTION, capabilities: capsMoney });
    addrPlain.key = keyUnderTest({ ...BASE, question: QUESTION, capabilities: capsPlain });
  }

  check(
    "one question under two real capability sets produces TWO keys",
    addrMoney.key !== addrPlain.key,
    "ONE key — the money answer is now reachable by the non-money asker"
  );

  // THE COUNTERFACTUAL, AND IT IS NOT A TAUTOLOGY.
  //
  // The check above is satisfied by ANY difference between the two addresses.
  // This one blanks ONLY the capabilities and asserts the keys then collapse —
  // which proves the capability set is the sole thing separating them. It
  // fails if anything else has crept into the key: an employee id, a role, a
  // per-person prompt. That is a real bug it can catch, and it is the bug that
  // would quietly turn this cache into a per-person cache with a 0% hit rate.
  const blank = (a) =>
    cacheKey({
      question: QUESTION,
      capabilities: [],
      assistantKey: "mira",
      channelKey: "mira-web",
      clientIdHint: null,
      promptDigest: a.promptDigest,
    });
  check(
    "...and the capability set is the ONLY thing separating them: blank it and the two keys collapse into one",
    blank(addrMoney) === blank(addrPlain),
    "something other than capabilities differs between the two askers' keys"
  );

  // Whether the money boundary is crossed by real traffic, not just by this
  // fixture. Measured separately by scripts/cache-measure.mjs; asserted here so
  // the claim in 0115's header cannot go stale unnoticed.
  const convs2 = await selectAll(sb, "ai_conversations", "id, question, requested_by_employee_id", "created_at");
  const capsByEmployee = new Map();
  const askedBy = new Map();
  for (const c of convs2) {
    if (!c.requested_by_employee_id) continue;
    const k = normaliseQuestion(c.question);
    if (!k) continue;
    if (!capsByEmployee.has(c.requested_by_employee_id)) {
      const e = employees.find((x) => x.id === c.requested_by_employee_id);
      capsByEmployee.set(
        c.requested_by_employee_id,
        e ? rc.filter((r) => r.role_key === e.role_key).map((r) => r.capability_key) : []
      );
    }
    const caps = capsByEmployee.get(c.requested_by_employee_id);
    const s = askedBy.get(k) ?? { money: false, noMoney: false };
    if (caps.includes("client.money")) s.money = true;
    else s.noMoney = true;
    askedBy.set(k, s);
  }
  const crossers = [...askedBy.entries()].filter(([, s]) => s.money && s.noMoney);
  check(
    `real traffic already crosses the money boundary on ${crossers.length} question(s) — a question-only cache would have served across it`,
    crossers.length > 0,
    "no crossing found, so this design is defending against something not yet observed"
  );
  for (const [q] of crossers.slice(0, 5)) console.log(`        crossed: ${q.slice(0, 88)}`);

  return { sb, capsMoney, capsPlain, addrMoney, addrPlain, QUESTION, PRICED, REDACTED };
}

/**
 * PHASE 2b — THE TABLE ROUND TRIP. Needs migration 0115 applied.
 *
 * Deliberately separate from the directory phase above so that "the split is
 * proven" and "the round trip is proven" are two answers rather than one. The
 * coordinator applies the migration; until then this reports NOT_EXERCISED and
 * the suite exits 2, which is not a pass.
 */
async function phaseRoundTrip(ctx) {
  if (!ctx) return;
  const { sb, capsMoney, capsPlain, addrMoney, addrPlain, QUESTION, PRICED, REDACTED } = ctx;
  const env = loadEnvLocal();

  section("7. THE ROUND TRIP — hit, miss, and the split enforced by the table");

  if (!(await tableIsThere(sb))) {
    skip("answer_cache exists", "migration 0115 not applied yet — the coordinator applies it");
    skip("a hit is served", "no table");
    skip("a miss is not served", "no table");
    skip("the money answer never reaches the non-money asker", "no table");
    skip("answer_cache_expiry stops at Singapore midnight", "no table");
    skip("RLS blocks the anon key against a NON-EMPTY table", "no table");
    return;
  }
  check("answer_cache exists", true);

  // ── The expiry, computed by Postgres, never by JavaScript ────────────────
  const expiryAt = async (iso) => {
    const { data, error } = await sb.rpc("answer_cache_expiry", { p_now: iso });
    if (error) throw new Error(`answer_cache_expiry: ${error.message}`);
    return new Date(data);
  };
  try {
    // 23:30 Singapore = 15:30 UTC. Must expire at Singapore midnight (16:00
    // UTC), 30 minutes later — NOT six hours later, which would carry a
    // day-count across the boundary 0025 pinned.
    const late = await expiryAt("2026-08-24T15:30:00Z");
    check(
      "an entry made at 23:30 SGT expires at Singapore midnight, not +6h",
      late.toISOString() === "2026-08-24T16:00:00.000Z",
      `got ${late.toISOString()}`
    );
    // 09:00 Singapore = 01:00 UTC. Six hours is the binding limit here.
    const morning = await expiryAt("2026-08-24T01:00:00Z");
    check(
      "an entry made at 09:00 SGT expires 6h later, before the day turns",
      morning.toISOString() === "2026-08-24T07:00:00.000Z",
      `got ${morning.toISOString()}`
    );
  } catch (e) {
    check("answer_cache_expiry behaves", false, String(e));
  }

  createdKeys.push(addrMoney.key, addrPlain.key);

  // ── PROVE A MISS ─────────────────────────────────────────────────────────
  const coldPlain = await lookupAnswer(sb, addrPlain);
  check("before anything is stored, the non-money asker MISSES", coldPlain.hit === false, JSON.stringify(coldPlain));

  // ── STORE THE MONEY ANSWER ───────────────────────────────────────────────
  const stored = await storeAnswer(sb, {
    address: addrMoney,
    question: QUESTION,
    assistantKey: "mira",
    channelKey: "mira-web",
    clientIdHint: null,
    answer: PRICED,
    modelUsed: "kimi-k2.6",
    tier: "medium",
    providerKey: "moonshot",
    toolsUsed: ["find_client", "client_360"],
    sourceConversationId: null,
  });
  check("the money asker's answer stores", stored.stored, stored.detail);

  // ── PROVE A HIT ──────────────────────────────────────────────────────────
  const hitMoney = await lookupAnswer(sb, addrMoney);
  check("the money asker HITS", hitMoney.hit === true, JSON.stringify(hitMoney));
  check(
    "the hit returns the same answer",
    hitMoney.hit === true && hitMoney.answer === PRICED
  );
  check(
    "the hit reports the ORIGINAL model, not the model that would have run",
    hitMoney.hit === true && hitMoney.originalModel === "kimi-k2.6"
  );

  // ── THE ASSERTION THE WHOLE ITEM IS ABOUT ────────────────────────────────
  const leak = await lookupAnswer(sb, addrPlain);
  check(
    "THE SPLIT: the non-money asker still MISSES after the money answer is cached",
    leak.hit === false,
    leak.hit ? "SERVED THE MONEY ANSWER" : ""
  );
  check(
    "THE SPLIT: no priced text reaches the non-money asker",
    !(leak.hit === true && String(leak.answer).includes("4,800")),
    "the contract value was served to somebody without client.money"
  );

  // ── AND THE REDACTED ENTRY IS ITS OWN ROW ────────────────────────────────
  const storedPlain = await storeAnswer(sb, {
    address: addrPlain,
    question: QUESTION,
    assistantKey: "mira",
    channelKey: "mira-web",
    clientIdHint: null,
    answer: REDACTED,
    modelUsed: "kimi-k2.6",
    tier: "medium",
    providerKey: "moonshot",
    toolsUsed: ["find_client", "client_360"],
    sourceConversationId: null,
  });
  check("the non-money asker's redacted answer stores as its own entry", storedPlain.stored, storedPlain.detail);

  const hitPlain = await lookupAnswer(sb, addrPlain);
  check("the non-money asker now HITS their own entry", hitPlain.hit === true);
  check(
    "and that entry carries NO contract value",
    hitPlain.hit === true && !hitPlain.answer.includes("4,800")
  );

  const hitMoney2 = await lookupAnswer(sb, addrMoney);
  check(
    "the money asker still gets the priced answer, unaffected",
    hitMoney2.hit === true && hitMoney2.answer === PRICED
  );

  // Two rows, one question, verified in the table rather than inferred.
  const { data: rows, error: rowsErr } = await sb
    .from("answer_cache")
    .select("key, capability_keys, answer, question_key, hit_count, tools_used, expires_at")
    .eq("question_key", normaliseQuestion(QUESTION));
  if (rowsErr) {
    check("both entries are visible in the table", false, rowsErr.message);
  } else {
    check(`one question, ${rows.length} entries in the table (expected 2)`, rows.length === 2);
    check(
      "each entry stores a canonical (sorted, deduped) capability list",
      rows.every((r) => JSON.stringify(r.capability_keys) === JSON.stringify(canonicalCapabilities(r.capability_keys)))
    );
    check(
      "exactly one of the two entries carries client.money",
      rows.filter((r) => r.capability_keys.includes("client.money")).length === 1
    );
    check("every entry names the tools that produced it", rows.every((r) => (r.tools_used ?? []).length > 0));
    check("every entry has a future expiry", rows.every((r) => new Date(r.expires_at) > new Date()));
  }

  // ── THE SECOND GATE: caps that disagree with the key are a MISS ──────────
  const { data: forged, error: forgedErr } = await sb.rpc("answer_cache_take", {
    p_key: addrMoney.key,
    p_capability_keys: capsPlain,
  });
  check(
    "answer_cache_take refuses a key whose stored capabilities differ from the presented ones",
    !forgedErr && (!forged || forged.length === 0),
    forgedErr ? forgedErr.message : "it returned a row"
  );

  // ── RLS, PROVED AGAINST A NON-EMPTY TABLE ────────────────────────────────
  section("8. RLS — proved with rows in the table, not against an empty one");
  // 16.A.1.3's warning, answered: an RLS-protected table and an empty one both
  // answer `[]` to the anon key. This runs AFTER two rows were written above,
  // so a `[]` here is evidence rather than a coincidence.
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!anonKey) {
    skip("the anon key cannot read answer_cache", "NEXT_PUBLIC_SUPABASE_ANON_KEY not set");
  } else {
    const anon = createClient(env.NEXT_PUBLIC_SUPABASE_URL, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: anonRows, error: anonErr } = await anon.from("answer_cache").select("key, answer");
    // 16.A.1.3: an RLS-protected table and an empty one both answer []. This
    // check is only meaningful because two rows were just written above.
    check(
      "the anon key reads NOTHING from a table that demonstrably has rows",
      Boolean(anonErr) || (anonRows ?? []).length === 0,
      `anon read ${(anonRows ?? []).length} rows`
    );
  }
}

async function cleanup() {
  if (createdKeys.length === 0) return;
  try {
    const sb = v2Client(loadEnvLocal());
    const { error } = await sb.from("answer_cache").delete().in("key", createdKeys);
    if (error) console.log(`\n  cleanup: FAILED to remove ${createdKeys.length} eval rows — ${error.message}`);
    else console.log(`\n  cleanup: removed ${createdKeys.length} eval rows`);
  } catch (e) {
    console.log(`\n  cleanup: threw — ${String(e)}`);
  }
}

async function main() {
  console.log("\nANSWER CACHE — capability split (16.A.5)");
  if (SEED) console.log(`\n!! SEEDED DEFECT: ${SEED} — this run is EXPECTED to fail\n`);
  console.log(`   key version ${ANSWER_CACHE_KEY_VERSION} · cache-hit model sentinel "${CACHE_HIT_MODEL}"`);

  phasePure();

  try {
    const sb = v2Client(loadEnvLocal());
    // 2a proves the split on the real directory and needs no new table.
    // 2b proves the round trip and needs 0115.
    const ctx = await phaseDirectory(sb);
    await phaseRoundTrip(ctx);
  } catch (e) {
    check("the live phase ran", false, e instanceof Error ? e.message : String(e));
  } finally {
    await cleanup();
  }

  console.log(`\n  ${passed} passed · ${failed} failed · ${notExercised} not exercised\n`);

  if (failed > 0) {
    console.log("  FAIL\n");
    process.exit(1);
  }
  if (notExercised > 0) {
    console.log(
      "  NOT_EXERCISED — every check that ran passed, but part of this suite did not run.\n" +
        "  This is deliberately NOT a pass: a suite that skipped the capability split\n" +
        "  proves nothing about the capability split. Exit 2.\n"
    );
    process.exit(2);
  }
  console.log("  PASS\n");
}

await main();
