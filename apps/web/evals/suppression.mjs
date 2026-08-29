/**
 * R24 — the JS suppression matcher and the SQL one must agree.
 *
 * `scripts/suppression.mjs` duplicates `is_subject_suppressed()` (0169)
 * because the syncs cannot afford one RPC per candidate. This suite is the
 * price of that duplication, and the repo has the scar that justifies it:
 * `canonical_domain()` and its JS twin disagreed on embedded newlines, and a
 * supposedly no-op sync re-run created 6 clients and 16 websites.
 *
 * The failure here is worse than duplicate rows. If the JS side says "not
 * suppressed" where the SQL side says otherwise, a person who asked to be
 * erased is silently re-created on the next nightly run — and nothing errors,
 * because from the sync's point of view it just inserted a contact.
 *
 * THE CASE THAT MATTERS MOST IS THE ONE THAT MUST NOT MATCH. Name alone is
 * never enough: 294 client names in this data cover more than one email
 * address, and rows named "Michelle" carry ten addresses across nine
 * companies. A name-only match would suppress strangers — a data-protection
 * failure pointing the other way.
 *
 * Live, so it self-skips without credentials (CI, gate:push). Cleans up every
 * row it writes, pass or fail.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";
import { loadSuppressions, isSuppressed } from "../scripts/suppression.mjs";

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
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const MARK = "eval-r24-suppression";

const env = (() => {
  try {
    return loadEnvLocal();
  } catch {
    return null;
  }
})();

if (!env?.NEXT_PUBLIC_SUPABASE_URL || !env?.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("R24 — suppression matcher parity");
  console.log("  SKIPPED — no Supabase service credentials (expected in CI / gate:push).");
  process.exitCode = 0;
} else {
  const sb = v2Client(env);

  const sqlSays = async (c) => {
    const { data, error } = await sb.rpc("is_subject_suppressed", {
      p_email: c.email ?? null,
      p_full_name: c.full_name ?? null,
      p_phone: c.phone ?? null,
    });
    if (error) throw new Error(`is_subject_suppressed: ${error.message}`);
    return data === true;
  };

  const cleanup = async () => {
    const { error } = await sb.from("data_subject_suppressions").delete().eq("reason", MARK);
    if (error) console.log(`  (cleanup failed: ${error.message})`);
  };

  try {
    await cleanup();

    const { data: emp, error: empErr } = await sb.from("employees").select("id").limit(1).single();
    if (empErr) throw new Error(`no employee to attribute the suppression to: ${empErr.message}`);

    section("1. An empty list matches nobody");
    {
      const list = await loadSuppressions(sb);
      const active = list.length;
      const probe = { email: "nobody@example.invalid", full_name: "Nobody At All", phone: "+65 9000 0000" };
      // Only meaningful if there is genuinely nothing on file for this probe —
      // which is true by construction, since the address is in the reserved
      // .invalid TLD.
      ok("JS says not suppressed", isSuppressed(list, probe) === false, `${active} active row(s) on file`);
      ok("SQL agrees", (await sqlSays(probe)) === false);
    }

    section("2. An email suppression matches, in any casing or spacing");
    {
      const { error } = await sb.from("data_subject_suppressions").insert({
        email: "Erase.Me@Example.Com",
        reason: MARK,
        approved_by_employee_id: emp.id,
      });
      if (error) throw new Error(`insert: ${error.message}`);

      const list = await loadSuppressions(sb);
      const cases = [
        { label: "exact", c: { email: "Erase.Me@Example.Com" }, expect: true },
        { label: "lowercased", c: { email: "erase.me@example.com" }, expect: true },
        { label: "with surrounding spaces", c: { email: "  erase.me@example.com  " }, expect: true },
        { label: "a different address", c: { email: "someone.else@example.com" }, expect: false },
      ];
      for (const { label, c, expect } of cases) {
        const js = isSuppressed(list, c);
        const sql = await sqlSays(c);
        ok(`${label}: JS and SQL agree`, js === sql, `js=${js} sql=${sql}`);
        ok(`${label}: and the answer is ${expect}`, js === expect, String(js));
      }
    }

    section("3. THE ONE THAT MUST NOT MATCH — a name on its own");
    {
      const { error } = await sb.from("data_subject_suppressions").insert({
        full_name: "Michelle",
        phone: "+65 9123 4567",
        reason: MARK,
        approved_by_employee_id: emp.id,
      });
      if (error) throw new Error(`insert: ${error.message}`);

      const list = await loadSuppressions(sb);
      const nameOnly = { full_name: "Michelle" };
      const nameAndPhone = { full_name: "michelle", phone: "91234567" };
      const nameWrongPhone = { full_name: "Michelle", phone: "+65 9999 0000" };

      const jsNameOnly = isSuppressed(list, nameOnly);
      ok("a NAME ALONE does not suppress — it would erase strangers", jsNameOnly === false, `js=${jsNameOnly}`);
      ok("SQL agrees a name alone does not match", (await sqlSays(nameOnly)) === false);

      const jsBoth = isSuppressed(list, nameAndPhone);
      ok("name + phone DOES suppress, ignoring case and phone formatting", jsBoth === true, `js=${jsBoth}`);
      ok("SQL agrees", (await sqlSays(nameAndPhone)) === true);

      const jsWrong = isSuppressed(list, nameWrongPhone);
      ok("the same name with a different phone does not suppress", jsWrong === false, `js=${jsWrong}`);
      ok("SQL agrees", (await sqlSays(nameWrongPhone)) === false);
    }

    section("4. A deactivated suppression stops applying");
    {
      await sb
        .from("data_subject_suppressions")
        .update({ active: false, deactivated_at: new Date().toISOString() })
        .eq("reason", MARK)
        .eq("email", "Erase.Me@Example.Com");

      const list = await loadSuppressions(sb);
      const c = { email: "erase.me@example.com" };
      const js = isSuppressed(list, c);
      const sql = await sqlSays(c);
      ok("JS no longer suppresses a deactivated row", js === false, `js=${js}`);
      ok("SQL agrees", sql === false, `sql=${sql}`);
    }

    section("5. Prove the matcher can FAIL — a deliberately broken twin is caught");
    {
      // If the two sides could never disagree, sections 2-4 prove nothing about
      // the parity they claim to check. A name-only matcher is exactly the
      // wrong implementation this design exists to rule out.
      const brokenMatcher = (list, c) =>
        list.some((s) => s.full_name && c.full_name && s.full_name.toLowerCase() === c.full_name.toLowerCase());
      const { error } = await sb.from("data_subject_suppressions").insert({
        full_name: "Michelle",
        phone: "+65 9123 4567",
        reason: MARK,
        approved_by_employee_id: emp.id,
      });
      if (error) throw new Error(`insert: ${error.message}`);
      const list = await loadSuppressions(sb);
      const nameOnly = { full_name: "Michelle" };
      const brokenSays = brokenMatcher(list, nameOnly);
      const sqlSaysNo = await sqlSays(nameOnly);
      ok(
        "a name-only matcher DISAGREES with SQL — so this suite can detect drift",
        brokenSays === true && sqlSaysNo === false,
        `broken=${brokenSays} sql=${sqlSaysNo} — if these matched, sections 2-4 would be vacuous`
      );
    }
  } catch (e) {
    ok("the suite ran to completion", false, String(e));
  } finally {
    await cleanup();
    const { count } = await sb
      .from("data_subject_suppressions")
      .select("id", { count: "exact", head: true })
      .eq("reason", MARK);
    ok("every row this suite created was removed", count === 0, `${count} left`);
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}
