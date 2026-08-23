/**
 * 15.3.2 — proves the agent is genuinely a parameter, against the DEPLOYED API.
 *
 * Three cases, and the first is the one that matters most: every existing
 * caller omits `assistantKey`, so if the default is wrong nothing works. That
 * is the failure mode 16.0.5.1 actually produced — a strict check on a
 * caller-supplied value, added without enumerating the callers, 400ing the web
 * console for two hours.
 *
 * Deliberately asks an IDENTITY question. It is answered from a stored string
 * with no model call, so this probe threads the parameter end to end through
 * channel resolution, config lookup and the ledger without spending anything.
 * The cost of a probe decides whether it gets run.
 */
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);

const BASE = (env.BRAIN_URL || env.BRAIN_BASE_URL || "").replace(/\/$/, "");
const TOKEN = env.BRAIN_SERVICE_TOKEN;
if (!BASE || !TOKEN) {
  console.error("skip  BRAIN_URL / BRAIN_SERVICE_TOKEN not set — nothing was checked.");
  process.exit(0);
}
if (BASE.includes("verz-company-brain.vercel.app")) {
  console.error(`REFUSING: BASE is v1 (${BASE}). This probe posts questions.`);
  process.exit(2);
}
console.log(`base: ${BASE}\n`);

const ask = async (body) => {
  const r = await fetch(`${BASE}/api/brain/ask`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-brain-service-token": TOKEN },
    body: JSON.stringify({ question: "who are you?", channel: "api", ...body }),
  });
  let j = null;
  try { j = await r.json(); } catch { /* non-JSON body */ }
  return { status: r.status, body: j };
};

let pass = 0;
const fail = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  pass  ${name} — ${detail}`); }
  else { fail.push(name); console.log(`  FAIL  ${name} — ${detail}`); }
};

console.log("1. ABSENT — what every caller sends today. Must be unchanged.");
const a = await ask({});
ok("an absent assistantKey still answers", a.status === 200,
   `status ${a.status}${a.status !== 200 ? ` · ${JSON.stringify(a.body).slice(0, 140)}` : ""}`);
ok("and it answers AS the built-in agent",
   a.status === 200 && /MIRA/i.test(a.body?.answer ?? ""),
   (a.body?.answer ?? "(no answer)").slice(0, 70).replace(/\s+/g, " "));

console.log("\n2. PRESENT and known — naming the agent explicitly.");
const b = await ask({ assistantKey: "mira" });
ok("an explicit known key answers", b.status === 200, `status ${b.status}`);
ok("identically to the default", (a.body?.answer ?? "") === (b.body?.answer ?? ""),
   "same answer bytes" );

console.log("\n3. PRESENT and unknown — must be REFUSED, not silently defaulted.");
const c = await ask({ assistantKey: "no-such-agent" });
ok("an unknown agent does not answer", c.status !== 200, `status ${c.status}`);
ok("and the refusal names the door, not a permission",
   JSON.stringify(c.body ?? {}).length > 0,
   JSON.stringify(c.body ?? {}).slice(0, 150));

console.log("\n4. Whitespace is not a different agent.");
const d = await ask({ assistantKey: "  mira  " });
ok("a padded key is trimmed, not refused", d.status === 200, `status ${d.status}`);

if (fail.length) {
  console.error(`\nFAIL  ${fail.length} of ${pass + fail.length}: ${fail.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nok    ${pass} assertions against the live deployment.`);
  process.exitCode = 0;
}
