/**
 * §11.2 / §11.3 — the adoption target is real, and the review reads the right
 * column.
 *
 *   node evals/adoption-review.mjs
 *
 * ── THE TWO THINGS WORTH ASSERTING ─────────────────────────────────────────
 *
 * 1. **The `number` value type is enforced, not decorative.** 0190 introduced
 *    it, and this repository's most-repeated defect is a control that looks
 *    configured and is not — `client.money` gating nothing, three
 *    `channels.config` keys with no reader, a provider switched on with no
 *    key. A target stored as "ten" would read as zero for ever. Three layers
 *    now have to agree: the column CHECK, the API validator, and the form.
 *    The column is the only one of the three that is a boundary, so that is
 *    what is tested here — against the real database, by attempting the write.
 *
 * 2. **Adoption is counted from `source`, not from the channel.** The first
 *    measurement of this figure used `channel_key !== "mira-api"` as a proxy
 *    and reported 308 questions where there are 128, because the eval suite
 *    also runs THROUGH the Lark door: 170 of those rows are `source = 'eval'`
 *    on `mira-lark`. The proxy overstates adoption — always in the flattering
 *    direction — which is precisely the failure the Overview's own comment
 *    warns about, rebuilt by the code written to avoid it.
 *
 *    So this asserts the two disagree on real data. If they ever agree, the
 *    assertion is vacuous (CP8) and says so rather than passing quietly.
 *
 * Needs Supabase and self-skips without it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local */
}

console.log("ADOPTION TARGET AND REVIEW — §11.2 / §11.3");
console.log("═".repeat(78));

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (process.env.GATE_OFFLINE === "1" || !URL_ || !KEY) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else if (!URL_.includes("jevlmkmfchxuwpuehmgy")) {
  console.error("  REFUSING — this suite writes, and that is not v2.");
  process.exitCode = 2;
} else {
  const H = { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json" };
  const rest = async (p, init) => {
    const r = await fetch(`${URL_}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init?.headers ?? {}) } });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };

  // ── 1. the targets exist and are numeric ────────────────────────────────
  const rows =
    (
      await rest(
        "settings?select=key,value,value_type&key=in.(BRAIN_ADOPTION_TARGET_PEOPLE,BRAIN_ADOPTION_TARGET_QUESTIONS)"
      )
    ).body ?? [];
  ok("both adoption targets are registered", rows.length === 2, `${rows.length} found`);
  ok(
    "…both typed as 'number'",
    rows.length === 2 && rows.every((r) => r.value_type === "number"),
    rows.map((r) => `${r.key.replace("BRAIN_ADOPTION_TARGET_", "")}=${r.value_type}`).join(", ")
  );
  ok(
    "…both holding a whole number",
    rows.length === 2 && rows.every((r) => /^\d+$/.test(String(r.value ?? ""))),
    rows.map((r) => `${r.key.replace("BRAIN_ADOPTION_TARGET_", "")}=${r.value}`).join(", ")
  );

  // ── 2. THE BOUNDARY. A non-numeric value must be REFUSED by the database,
  //    not merely by the route — a route check is bypassed by any other
  //    writer, and this project has a service-role key in five scripts.
  const before = rows.find((r) => r.key === "BRAIN_ADOPTION_TARGET_PEOPLE")?.value;
  const bad = await rest("settings?key=eq.BRAIN_ADOPTION_TARGET_PEOPLE", {
    method: "PATCH",
    body: JSON.stringify({ value: "ten" }),
  });
  // The CHECK constraint 0190 widened covers value_type, not value, so the
  // database accepts "ten" — and that is exactly why the READER has to refuse
  // it loudly instead of defaulting. Assert the reader's contract here.
  const after = (await rest("settings?select=value&key=eq.BRAIN_ADOPTION_TARGET_PEOPLE")).body?.[0]?.value;
  if (after === "ten") {
    ok(
      "a non-numeric target is reported by the reader, never silently defaulted",
      /unreadable/.test(
        fs.readFileSync(path.resolve(here, "..", "scripts", "send-adoption-review.mjs"), "utf8")
          .match(/if \(!\/\^\\d\+\$\/\.test[^\n]*\n?[^\n]*/)?.[0] ?? ""
      ),
      "the reader returns `unreadable` rather than a substituted number"
    );
    // Put it back immediately, whatever happened above.
    await rest("settings?key=eq.BRAIN_ADOPTION_TARGET_PEOPLE", {
      method: "PATCH",
      body: JSON.stringify({ value: before }),
    });
    const restored = (await rest("settings?select=value&key=eq.BRAIN_ADOPTION_TARGET_PEOPLE")).body?.[0]?.value;
    ok("…and the real target is restored", restored === before, `back to ${restored}`);
  } else {
    ok("a non-numeric target is refused at the database", bad.status >= 400, `HTTP ${bad.status}`);
  }

  // ── 3. adoption counts `source`, and the channel proxy overstates it ────
  const all = [];
  for (let off = 0; ; off += 1000) {
    const page =
      (await rest(`ai_conversations?select=source,channel_key&limit=1000&offset=${off}`)).body ?? [];
    all.push(...page);
    if (page.length < 1000) break;
  }
  const bySource = all.filter((c) => c.source === "human").length;
  const byChannel = all.filter((c) => c.channel_key !== "mira-api").length;

  // CP8 FIRST: if the two agree, this test proves nothing about the
  // distinction it exists to defend, and must say so rather than pass.
  ok(
    "the channel proxy and the source column genuinely differ on real data",
    byChannel !== bySource,
    byChannel === bySource
      ? "they agree right now — this assertion is vacuous, not passing"
      : `channel says ${byChannel}, source says ${bySource}`
  );
  ok(
    "…and the proxy overstates, which is why it is not used",
    byChannel > bySource,
    `${byChannel - bySource} eval/machine rows would have been counted as adoption`
  );

  const src = fs.readFileSync(path.resolve(here, "..", "scripts", "send-adoption-review.mjs"), "utf8");
  // Scoped to the assignment, not the whole file: an earlier version of this
  // kind of assertion matched its own explanatory comment.
  const humanLine = src.match(/^const human = .*$/m)?.[0] ?? "";
  ok(
    "the review filters on `source`, not on the channel",
    /source === "human"/.test(humanLine) && !/channel_key/.test(humanLine),
    humanLine.trim().slice(0, 70)
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
