/**
 * eval:column-priority — roadmap 2.1.6 / 2.10.5.8.
 *
 * A table's header and body are two lists written hundreds of lines apart, and
 * `hideBelow` has to agree across both. If a header hides a column at `md` and
 * its cell does not, every row below that breakpoint **shears** — cells slide
 * under the wrong headings, silently, and only on a phone. Nobody developing
 * on a laptop sees it, which is exactly the class of defect this console keeps
 * shipping (a Pause button that could not write, an eval that passed
 * vacuously, a redaction that covered two of six buckets).
 *
 * ── THE CHECK IS A PARITY ARGUMENT, NOT A PARSE ───────────────────────────
 *
 * Properly matching header cells to body cells means understanding conditional
 * rendering, fragments and component boundaries — a React parser, for a rule
 * that can be stated much more simply: **a column appears exactly twice in the
 * file, once as a heading and once as a cell.** So every distinct `hideBelow`
 * value must occur an EVEN number of times per file. A shear is a header
 * without its cell or a cell without its header, and both make the count odd.
 *
 * It is a weaker statement than "they line up", and it is honest about that:
 * two columns that swapped breakpoints with each other would still be even.
 * What it catches is the mistake people actually make — editing one list and
 * not the other — and it costs nothing.
 *
 * ── AND THE TWO RULES THAT ARE NOT ABOUT PARITY ───────────────────────────
 *
 * Never hide the column that identifies the row, and never hide the only
 * column that can carry a warning. Both are asserted by name below, because
 * they are the difference between a narrow table and a misleading one.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

let pass = 0;
let fail = 0;
const ok = (label, cond, detail) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`);
  cond ? pass++ : fail++;
};

const roots = ["app", "components"];
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.tsx$/.test(p)) files.push(p);
  }
};
for (const r of roots) walk(r);

console.log("COLUMN PRIORITY — header and body must agree\n");

const users = files.filter((f) => /hideBelow=/.test(readFileSync(f, "utf8")));
ok(
  "the vocabulary is in use",
  users.length > 0,
  users.length ? users.join(", ") : "nothing declares a column priority — either nothing needed it, or the primitive is unused"
);

for (const f of users) {
  const src = readFileSync(f, "utf8");
  const counts = new Map();
  for (const m of src.matchAll(/hideBelow=(?:"([a-z]+)"|\{"([a-z]+)"\})/g)) {
    const v = m[1] ?? m[2];
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const odd = [...counts].filter(([, n]) => n % 2 !== 0);
  ok(
    `${f}: every breakpoint is used an even number of times`,
    odd.length === 0,
    odd.length
      ? `odd: ${odd.map(([v, n]) => `${v}×${n}`).join(", ")} — a heading without its cell, or a cell without its heading, shears every row below that width`
      : [...counts].map(([v, n]) => `${v}×${n}`).join(", ")
  );

  // The identity column and the warning column, by name. `hideBelow` on the
  // same line as either is the mistake worth failing on.
  const bad = [];
  for (const line of src.split("\n")) {
    if (!/hideBelow=/.test(line)) continue;
    if (/label="(Person|Name|Client|Title|Document)"/.test(line)) bad.push(line.trim().slice(0, 70));
    if (/label="Status"/.test(line)) bad.push(line.trim().slice(0, 70));
  }
  ok(
    `${f}: the identity and status columns survive to the narrowest width`,
    bad.length === 0,
    bad.length ? bad.join(" · ") : "neither is hidden"
  );
}

console.log(`\n${fail === 0 ? "all checks passed" : `${fail} failed`}`);
process.exitCode = fail === 0 ? 0 : 1;
