#!/usr/bin/env node
/**
 * Roadmap 4.5 — turn Laravel's "Type of Hosting Plan" dropdown into a migration.
 *
 *   node scripts/build-hosting-types.mjs hosting-types.txt
 *   node scripts/build-hosting-types.mjs hosting-types.json
 *
 * ── WHY THIS IS A GENERATOR AND NOT A TABLE ───────────────────────────────
 *
 * `maintenance_plans.hosting_type_raw` holds a bare integer — 13 distinct
 * values across 3,358 plans — and nothing in any system Verz runs says what
 * they mean. `client_360` shows the number, MIRA cannot say "Business 40", and
 * a renewal conversation about hosting has to happen without it.
 *
 * The obvious move is to create an empty `hosting_types` lookup now and fill it
 * later. That would be **a control that looks configured and is not** — the
 * defect this repository has recorded five times (`client.money` gating
 * nothing, three `channels.config` keys nobody read, `model_providers.status`
 * changing nothing, `max_approval_tier`, `models.cached_input_cost_per_mtok`).
 * So nothing is created until the labels exist. This script takes them and
 * prints a migration; no labels, no table.
 *
 * ── WHY THE DATA CANNOT SUPPLY THEM, MEASURED 2026-09-01 ─────────────────
 *
 * `type_of_projects` was resolved without the PHP by correlating against
 * `maintenance_types` titles — WordPress-named plans landed on raw 1 (98.9%),
 * Shopify-named on raw 3 (99.4%). The same technique was tried here against
 * Lark's hosting lines and **it cannot work, for a reason worth writing down:**
 *
 *   Lark records the PROVIDER. Laravel records a PLAN TIER.
 *
 * `service_lines.plan_name` and `service_lines.provider` hold identical values
 * on every hosting line — 1,002 "GCE Hosting", 974 "Vodien", then a tail of 15
 * one-offs. So the correlation is drowned by base rate: "GCE Hosting" is the
 * top answer for raw 1, 2, 4, 5, 10, 11 and 12 alike, at 43-100%, because it is
 * the top answer for everything. **Two systems recording different facts cannot
 * corroborate each other**, and that is the finding, not a failed attempt.
 *
 * ── WHAT IT ACCEPTS ───────────────────────────────────────────────────────
 *
 * Either the raw `<select>` HTML copied from the Laravel admin page — the
 * `value="N"` attributes ARE the integers, which is why the roadmap asks for
 * the HTML rather than a typed list — or a JSON object of {"1": "Label", …}.
 * HTML is preferred: a typed list conveys ORDER, and order is an assumption.
 * The attribute is the fact.
 */
import fs from "node:fs";
import path from "node:path";

const file = process.argv[2];
if (!file) {
  console.error("usage: node scripts/build-hosting-types.mjs <file.html|file.json>");
  console.error("       the file holds the <select> element, or {\"1\":\"Label\",...}");
  process.exit(1);
}

const raw = fs.readFileSync(file, "utf8").trim();

/** value -> label, from either shape. */
const pairs = new Map();
if (raw.startsWith("{")) {
  for (const [k, v] of Object.entries(JSON.parse(raw))) {
    const n = Number(k);
    if (Number.isInteger(n) && String(v).trim()) pairs.set(n, String(v).trim());
  }
} else {
  // Deliberately tolerant about attribute order and quoting, and deliberately
  // NOT a full HTML parser: this reads one element pasted out of a browser.
  for (const m of raw.matchAll(/<option[^>]*\bvalue\s*=\s*["']?(\d+)["']?[^>]*>([\s\S]*?)<\/option>/gi)) {
    const n = Number(m[1]);
    const label = m[2].replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").trim();
    // value="0" is the "-- select --" placeholder on every Laravel form here.
    if (Number.isInteger(n) && n > 0 && label) pairs.set(n, label);
  }
}

if (!pairs.size) {
  console.error("Found no option values. Paste the whole <select>…</select>, or use JSON.");
  process.exit(1);
}

/**
 * The values actually present in `maintenance_plans`, measured 2026-09-01.
 * Hardcoded rather than queried so this script needs no credentials and can be
 * run against a pasted file on any machine — and so the CHECK below is against
 * the state the migration was written for, not a moving one.
 */
const IN_USE = [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 15];
const COUNTS = { 1: 830, 2: 53, 3: 391, 4: 1381, 5: 24, 6: 7, 7: 7, 8: 36, 10: 62, 11: 13, 12: 193, 13: 17, 15: 344 };

const missing = IN_USE.filter((v) => !pairs.has(v));
const extra = [...pairs.keys()].filter((v) => !IN_USE.includes(v)).sort((a, b) => a - b);

console.log(`parsed ${pairs.size} option(s) from ${path.basename(file)}\n`);
for (const v of [...pairs.keys()].sort((a, b) => a - b)) {
  const n = COUNTS[v];
  console.log(`  ${String(v).padStart(3)}  ${pairs.get(v).padEnd(34)} ${n ? `${n} plans` : "not used in our data"}`);
}

// A MISSING LABEL IS A HARD STOP. A lookup that cannot name a value 830 plans
// carry is worse than no lookup: `client_360` would show a blank where it
// currently shows an honest integer, and blank reads as "none".
if (missing.length) {
  console.error(`\nREFUSING: no label for ${missing.join(", ")} — value(s) present on real plans.`);
  console.error("The dropdown may be filtered by user role, or an option is disabled. Send the full list.");
  process.exit(2);
}
if (extra.length) {
  console.log(`\n  (${extra.join(", ")} are in the dropdown and on no plan — kept, they are still real options.)`);
}

const next = "0202";  // 0201 became the connection-schedule correction
const sql = `-- Verz Company Brain — ${next}: what Laravel's hosting type integers mean.
--
-- Roadmap 4.5, open since 2026-08-15 and closed with data Rupash supplied from
-- the Laravel admin's own "Type of Hosting Plan" dropdown.
--
-- ── WHY THIS COULD NOT BE DERIVED, WHICH IS THE PART WORTH KEEPING ────────
--
-- \`type_of_projects\` WAS derived, without the PHP, by correlating against
-- \`maintenance_types\` titles: WordPress-named plans land on raw 1 (98.9%),
-- Shopify-named on raw 3 (99.4%). The same technique was tried here against
-- Lark's hosting lines on 2026-09-01 and cannot work:
--
--   Lark records the PROVIDER. Laravel records a PLAN TIER.
--
-- \`service_lines.plan_name\` and \`.provider\` hold identical values on every
-- hosting line — 1,002 "GCE Hosting", 974 "Vodien", a tail of 15 one-offs — so
-- "GCE Hosting" is the top co-occurrence for raw 1, 2, 4, 5, 10, 11 and 12
-- alike, at 43-100%, because it is the top answer for everything. **Two systems
-- recording different facts cannot corroborate each other.**
--
-- ── NO FOREIGN KEY, for the reason 0013 gives ────────────────────────────
--
-- This lookup cannot be synced from Laravel, so an FK would break the nightly
-- sync the day somebody adds a sixteenth hosting type in the admin. \`sync-
-- verify.mjs\` catches an unmapped value instead — the same trade 0013 made for
-- \`project_types\`, and for the same reason.
--
-- Every row is \`source\` = the dropdown itself, so there is no \`confidence\`
-- column here: 0013 needed one because half its rows were inferred from display
-- order. These are read off the form Laravel renders.

create table if not exists public.hosting_types (
  id    int primary key,
  title text not null
);

insert into public.hosting_types (id, title) values
${[...pairs.keys()]
  .sort((a, b) => a - b)
  .map((v) => `  (${v}, ${JSON.stringify(pairs.get(v))})`)
  .join(",\n")}
on conflict (id) do update set title = excluded.title;

comment on table public.hosting_types is
  'Laravel "Type of Hosting Plan" dropdown, value -> label, supplied from the admin form (roadmap 4.5). NOT synced and deliberately NOT an FK target: a sixteenth type added in Laravel must not break the nightly sync. sync-verify.mjs reports unmapped values instead.';

alter table public.hosting_types enable row level security;

drop policy if exists "hosting_types readable by authenticated" on public.hosting_types;
create policy "hosting_types readable by authenticated"
  on public.hosting_types for select to authenticated using (true);

do $$
declare
  v_unmapped int;
begin
  -- EVERY value on a real plan must resolve, or this lookup would turn an
  -- honest integer into a blank on client_360 — and blank reads as "none".
  select count(distinct hosting_type_raw) into v_unmapped
    from public.maintenance_plans
   where hosting_type_raw is not null
     and hosting_type_raw not in (select id from public.hosting_types);
  if v_unmapped > 0 then
    raise exception '${next}: % hosting_type_raw value(s) on real plans have no label', v_unmapped;
  end if;
end
$$;
`;

const out = path.resolve(process.cwd(), "..", "..", "supabase", "migrations", `${next}_hosting_types.sql`);
fs.writeFileSync(out, sql);
console.log(`\nwrote ${path.relative(process.cwd(), out)}`);
console.log("Apply with:  npx supabase db push --linked   (from the repo root)");
console.log("Then client360.ts can resolve `hosting_type` the way it already resolves `project_type`.");
