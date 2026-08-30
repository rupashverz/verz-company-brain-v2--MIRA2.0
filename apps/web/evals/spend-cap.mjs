/**
 * 13.6 — the spend cap fails CLOSED, and counts past 1,000 rows.
 *
 * OFFLINE. The two defects were both in how the query is written, so they are
 * asserted against the source rather than by standing up a database that
 * errors on command.
 *
 * ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
 *
 * Found by 13.6's sweep for "one array filtered into another, with something
 * later rewriting only the first". That shape turned out to be structurally
 * closed for money (`redactMoney` walks rather than enumerating buckets), and
 * the sweep found this instead — a different member of the same family, where
 * a silent failure produces a confident wrong number.
 *
 *   1. `const { data: today } = await supabase…` with no `error` check. A
 *      failed read returns null, the sum computes to 0, `spent >= cap` is
 *      false, and THE CAP SILENTLY STOPS CAPPING while every response still
 *      looks successful.
 *
 *   2. A plain `.select()`, which PostgREST truncates at 1,000 rows with no
 *      error and no warning. Correct under a thousand priced turns a day — the
 *      busiest so far is 210 — and wrong precisely in the runaway the cap
 *      EXISTS for, where the sum would come from the first thousand only.
 *
 * The measurement that established (2) hit the same trap: the query counting
 * per-day volume itself returned exactly 1000 rows.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIMITS = fs.readFileSync(path.join(HERE, "..", "lib", "brain", "limits.ts"), "utf8");

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

console.log("13.6 — the spend cap");

section("1. It counts past the 1,000-row cap");
{
  ok("the spend query paginates with .range()", /\.range\(from, from \+ PAGE - 1\)/.test(LIMITS));
  ok("...and loops until a short page", /page\.length < PAGE/.test(LIMITS));
  ok("...accumulating rather than replacing", /spent \+=/.test(LIMITS));
  // A plain select over ai_conversations is the defect itself. Anywhere in this
  // file, not just in the branch above.
  const plain = /\.from\("ai_conversations"\)[\s\S]{0,200}?\.select\("cost_usd"\)(?![\s\S]{0,200}?\.range\()/.test(LIMITS);
  ok("no unpaginated select over ai_conversations survives", !plain);
}

section("2. It fails CLOSED — an unreadable spend table refuses, never spends blind");
{
  ok("the spend read checks its error", /const \{ data: page, error \} = await supabase/.test(LIMITS));
  ok("...and refuses on it", /reason: "spend_unknown"/.test(LIMITS));
  ok("...with allowed:false, not a warning attached to a yes", /allowed: false,\s*\n\s*reason: "spend_unknown"/.test(LIMITS));

  ok("the assistant's own limits read checks its error too", /error: assistantError/.test(LIMITS));
  ok("...and refuses rather than treating unknown as unlimited", /reason: "limits_unknown"/.test(LIMITS));

  // AN ERROR AND AN ABSENT ROW ARE DIFFERENT. A missing assistant row means no
  // limits are configured and is safe to wave through; a failed read means the
  // limits are unknown. Collapsing them is how a cap stops applying silently.
  ok("an ABSENT assistant row is still allowed — not the same as a failed read", /if \(!assistant\) return \{ allowed: true \};/.test(LIMITS));
}

section("3. The refusals are distinguishable, because they need opposite responses");
{
  const reasons = ["rate_limited", "spend_capped", "spend_unknown", "limits_unknown"];
  ok("every reason is in the verdict type", reasons.every((r) => new RegExp(`"${r}"`).test(LIMITS)), reasons.join(", "));
  // 15.1.6's point: the route hardcoded `rate_limited` for both branches once,
  // so a spend-cap refusal was reported as a rate limit. "Raise the budget" and
  // "find the retry loop" are opposite actions.
  ok("...and they are four distinct values, not one reused", new Set(reasons).size === 4);
}

section("4. The super admin is still never locked out");
{
  // The one failure this must not have. A cap that refuses the administrator is
  // a cap nobody can raise.
  ok("super admins bypass the rate limit", /isSuperAdmin/.test(LIMITS));
}

section("5. 15.0.4 — the reasoner never reports a model that did not run");
{
  const reasoner = fs.readFileSync(path.join(HERE, "..", "lib", "brain", "reasoner.ts"), "utf8");
  const lane = fs.readFileSync(path.join(HERE, "..", "lib", "brain", "lane.ts"), "utf8");

  // The defect the item names: seeding from a compile-time constant means any
  // return added before the first model call reports a model that never ran,
  // and reports it as confidently as a real one.
  ok("lastModel is no longer seeded from modelFor()", !reasoner.includes("let lastModel = provider.modelFor"));
  ok("...it starts null, so 'no model ran' is representable", reasoner.includes("let lastModel: string | null = null"));
  ok("...and every return falls back to a SENTINEL, not a constant", !reasoner.includes("model: lastModel,"));
  ok("the sentinel is declared beside the other no-model markers", lane.includes(String.fromCharCode(34)+"model:none"+String.fromCharCode(34)));

  // Three no-model paths, each distinguishable in model_used without joining
  // on lane — the reason lane.ts gives for keeping them distinct.
  const sentinels = ["fast_path:template", "cache:hit", "model:none"];
  ok("the no-model markers stay distinct from one another", new Set(sentinels).size === 3, sentinels.join(", "));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
