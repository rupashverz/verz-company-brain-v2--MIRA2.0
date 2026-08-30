/**
 * 13.7 — redaction asserted at the API BOUNDARY, not at the function.
 *
 *   node evals/money-boundary.mjs
 *
 * The existing `eval:money` calls `redactMoney` directly, which is where the
 * 2026-08-18 bug was and is the right place to test that fix. 13.7 named what
 * it cannot catch: *"a route that forgets to call it at all would still
 * pass."*
 *
 * **A route had forgotten.** `GET /api/brain/client/:id` called
 * `getClient360(supabaseService(), …)` — service role, RLS bypassed — and
 * returned it verbatim, with no redaction and no capability check. Measured
 * against production on 2026-08-29: `contract_value` and `price` present and
 * unredacted. Anyone with a magic-link session could read commercial values,
 * which is every staff member regardless of role.
 *
 * ── IT ASKS AS A REAL PERSON WHO LACKS THE CAPABILITY ───────────────────────
 *
 * 13.7 said this needed "a whitelisted asker without `client.money`, which the
 * eval suite has no way to impersonate today". It does now: the route accepts
 * `employeeExternalId`, the same identity hint the Lark webhook passes, and 117
 * of 126 real employees lack `client.money`. So the test asks as an ACTIVE
 * STAFF MEMBER — a person who may use the Brain and may not see prices —
 * rather than as a synthetic fixture whose refusal would prove nothing about
 * the live population.
 *
 * LIVE — needs credentials and a deployed target, so it self-skips in CI.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();

if (!env?.BRAIN_URL || !env?.BRAIN_SERVICE_TOKEN || !env?.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("13.7 — money at the API boundary");
  console.log("  SKIPPED — needs BRAIN_URL, BRAIN_SERVICE_TOKEN and Supabase credentials.");
  process.exit(0);
}

const sb = v2Client(env);
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

/**
 * The keys `redact.ts` strips. Listed here so this suite fails if that list
 * shrinks — deliberately a second copy, because a test importing MONEY_FIELDS
 * would pass by agreeing with whatever the code currently says.
 *
 * ── `renewal_rate` IS DELIBERATELY NOT HERE, AND CHECKING WHY MATTERS ───────
 *
 * The first version of this suite listed it and reported a leak. It was wrong,
 * and the data settled it: on rows where it is set, `renewal_rate` holds
 * **15, 15, 100, 12.52** — a PERCENTAGE — while `renewal_rate_amount` holds
 * **7063, 30090, 1000, 8426**, the money. SATO confirms the relationship
 * exactly: 200,599 x 15% = 30,090.
 *
 * So MONEY_FIELDS is right to cover the amount and not the rate, and the
 * percentage alone reconstructs nothing while `contract_value`,
 * `maintenance_value` and `renewal_rate_amount` are all redacted.
 *
 * Recorded rather than quietly corrected, because "the redaction is leaking"
 * was two minutes from being a fix to code that was already correct.
 */
const MONEY_KEYS = ["contract_value", "maintenance_value", "renewal_rate_amount", "price"];

const hasMoneyKey = (text) => MONEY_KEYS.filter((k) => text.includes(`"${k}"`));

console.log("13.7 — money at the API boundary");

// ── PICK A CLIENT THAT ACTUALLY HAS PRICES ──────────────────────────────────
//
// CP8. A client with no priced line is redacted vacuously — every assertion
// below would pass against an empty result while proving nothing, which is the
// exact trap `eval:money` documents about itself.
const { data: priced, error: pErr } = await sb
  .from("service_lines")
  .select("client_id, price")
  .not("price", "is", null)
  .gt("price", 0)
  .limit(1);
if (pErr) throw new Error(`service_lines: ${pErr.message}`);
const clientId = priced?.[0]?.client_id;

// ── A REAL PERSON WITHOUT client.money ──────────────────────────────────────
const { data: withMoney, error: rcErr } = await sb
  .from("role_capabilities")
  .select("role_key")
  .eq("capability_key", "client.money");
if (rcErr) throw new Error(`role_capabilities: ${rcErr.message}`);
const moneyRoles = new Set((withMoney ?? []).map((r) => r.role_key));

const { data: staff, error: eErr } = await sb
  .from("employees")
  .select("full_name, role_key, lark_open_id")
  .eq("active", true)
  .not("lark_open_id", "is", null)
  .limit(300);
if (eErr) throw new Error(`employees: ${eErr.message}`);
const asker = (staff ?? []).find((e) => e.role_key === "staff" && !moneyRoles.has(e.role_key));

section("0. The fixture is capable of failing");
{
  ok("found a client that genuinely has priced lines", Boolean(clientId), clientId ?? "(none)");
  ok("found an ACTIVE employee whose role lacks client.money", Boolean(asker), asker ? `${asker.role_key}` : "(none)");
  ok("...and their role really is outside the money roles", asker ? !moneyRoles.has(asker.role_key) : false, `money roles: ${[...moneyRoles].join(", ")}`);
}

if (!clientId || !asker) {
  console.log("\n  Cannot run the boundary test without both. Failing rather than skipping:");
  console.log("  a suite that quietly passes when its fixture is missing is the one that lies.");
  console.log(`\n${pass} passed, ${fail + 1} failed\n`);
  process.exit(1);
}

const get = async (query) => {
  const res = await fetch(`${env.BRAIN_URL}/api/brain/client/${clientId}${query}`, {
    headers: { "x-brain-service-token": env.BRAIN_SERVICE_TOKEN },
  });
  return { status: res.status, text: await res.text() };
};

section("1. THE MACHINE CALLER still sees money — it is our own infrastructure");
{
  const r = await get("");
  ok("a service caller naming nobody is answered", r.status === 200, `HTTP ${r.status}`);
  // PROVES THE FIXTURE CARRIES MONEY AT ALL. Without this the refusal below
  // could be a client with no prices rather than a working redaction.
  ok("...and the payload really does contain money keys", hasMoneyKey(r.text).length > 0, hasMoneyKey(r.text).join(", ") || "(none)");
}

section("2. THE SAME REQUEST, AS A PERSON WITHOUT client.money");
{
  const r = await get(`?employeeExternalId=${encodeURIComponent(asker.lark_open_id)}`);
  ok("the request is still answered — they may use the Brain", r.status === 200, `HTTP ${r.status}`);

  // THE ASSERTION 13.7 ASKED FOR. Before 2026-08-29 this returned every
  // money key with no redaction and no capability check.
  const leaked = hasMoneyKey(r.text);
  ok("NO money key survives to the wire", leaked.length === 0, leaked.length ? `LEAKED: ${leaked.join(", ")}` : "none");

  // Walks the whole payload rather than checking the keys the code checks —
  // a test that enumerated the same buckets would pass against the bug.
  const walk = (v, hits) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, hits));
    else if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v)) {
        if (MONEY_KEYS.includes(k) && val !== null && val !== undefined) hits.push(k);
        walk(val, hits);
      }
    }
    return hits;
  };
  let body = null;
  try { body = JSON.parse(r.text); } catch { /* asserted below */ }
  ok("the response parses as JSON", body !== null);
  ok("...and no money value survives at ANY depth", body ? walk(body, []).length === 0 : false, body ? walk(body, []).join(", ") || "clean" : "unparsed");

  ok("the caller is TOLD values were withheld, not silently given less", r.text.includes("access_note") || r.text.toLowerCase().includes("commercial"), "");
}

section("3. It fails closed on an identity it cannot place");
{
  const r = await get("?employeeExternalId=ou_definitely_not_a_real_open_id");
  // Either refuse, or answer with no money. What must NOT happen is answering
  // WITH money to an unknown identity.
  const leaked = r.status === 200 ? hasMoneyKey(r.text) : [];
  ok("an unknown asker never receives money", leaked.length === 0, `HTTP ${r.status}${leaked.length ? " LEAKED " + leaked.join(", ") : ""}`);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
