#!/usr/bin/env node
/**
 * Does the admin console actually refuse people who are not admins?
 *
 * This suite exists because of §2.10.1.3: the console was guarded in exactly
 * one file, and nothing anywhere would have failed if a new screen or endpoint
 * shipped without a check. **The bug class is omission**, so the test has to be
 * about omission too, which is why the first half reads the source rather than
 * calling anything. A request-based test only covers the routes somebody
 * remembered to add to it, which is the same weakness wearing a different hat.
 *
 *   npm run eval:admin-auth                  static checks only
 *   npm run eval:admin-auth -- --live <url>  also calls the deployed app
 *
 * The live half sends NO session cookie, so it asserts the outermost gate
 * (middleware, 401 or a redirect to /login). Proving that a signed-in
 * NON-ADMIN is refused needs a real second account, which is roadmap work, and
 * saying so here is better than a suite that quietly checks something weaker
 * than its name suggests.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const webRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
let checks = 0;

function check(ok, label, detail) {
  checks++;
  if (ok) {
    console.log(`  ok    ${label}`);
  } else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ""}`);
  }
}

function walk(dir, filename) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, filename));
    else if (entry.name === filename) out.push(full);
  }
  return out;
}

const rel = (f) => path.relative(webRoot, f).replace(/\\/g, "/");

// ---------------------------------------------------------------------------
// 1. Every page under /admin resolves the guard for itself
// ---------------------------------------------------------------------------
console.log("\nEvery admin page guards itself");
/**
 * The ONE page allowed to use the weaker guard, named explicitly.
 *
 * requireAdminAllowingEnrolment() is still admin-only; what it skips is the
 * mandatory-two-factor redirect (0066). Security has to skip it because it is
 * where you enrol — sending an un-enrolled admin there and then bouncing them
 * off it is a loop with the only door on the outside.
 *
 * IT IS AN ALLOWLIST OF ONE, and it must stay one. A blanket "either guard
 * counts" would let any future page opt out of mandatory 2FA by choosing the
 * softer name — the forgetting-rather-than-deciding failure this whole eval
 * exists to catch.
 */
const MAY_SKIP_ENROLMENT_REDIRECT = new Set(["app/admin/security/page.tsx"]);
for (const file of walk(path.join(webRoot, "app", "admin"), "page.tsx")) {
  const src = fs.readFileSync(file, "utf8");
  const name = rel(file);
  const exempt = MAY_SKIP_ENROLMENT_REDIRECT.has(name);
  check(
    exempt
      ? /await\s+requireAdminAllowingEnrolment\(\)/.test(src)
      : /await\s+requireAdmin\(\)/.test(src),
    name,
    exempt
      ? "is on the enrolment-redirect allowlist but does not call `await requireAdminAllowingEnrolment()`. If it no longer needs the exemption, take it off the list rather than leaving both."
      : "no `await requireAdmin()`. The layout is not enough: Next does not re-render a shared layout on client-side navigation."
  );
}

// ---------------------------------------------------------------------------
// 2. Every admin API route goes through the shared gate
// ---------------------------------------------------------------------------
console.log("\nEvery admin API route goes through requireAdminApi");
for (const file of walk(path.join(webRoot, "app", "api", "admin"), "route.ts")) {
  const src = fs.readFileSync(file, "utf8");
  check(
    /await\s+requireAdminApi\(/.test(src),
    rel(file),
    "no `await requireAdminApi(req)`. A hidden screen is not an access control; this endpoint is reachable directly."
  );
  check(
    !/getAdminSession\(\)/.test(src),
    `${rel(file)} does not hand-roll the check`,
    "calls getAdminSession() directly, so it has its own copy of the rule and misses the cross-site check."
  );
}

// ---------------------------------------------------------------------------
// 3. The redirect that was an open redirect
// ---------------------------------------------------------------------------
console.log("\nSign-in cannot be redirected off-site (the @evil.com escape)");
// `pathToFileURL`, not the bare path: on Windows an absolute path starts with
// a drive letter and the ESM loader reads `c:` as a URL scheme it does not
// support. Node strips the types on the way in, which is why the `.ts` can be
// loaded here at all — the same trick `evals/v1-questions.mjs` uses, and it
// only keeps working while lib/auth.ts stays free of path aliases.
const { safeRedirectPath } = await import(
  pathToFileURL(path.join(webRoot, "lib", "auth.ts")).href
);
const origin = "https://verz-company-brain.vercel.app";
for (const [input, expected] of [
  ["/admin", "/admin"],
  ["/admin/people?q=poonam", "/admin/people?q=poonam"],
  ["@evil.com", "/"], // the one that actually escaped
  ["//evil.com", "/"],
  ["https://evil.com", "/"],
  ["/\\evil.com", "/"],
  ["", "/"],
  [null, "/"],
]) {
  const got = safeRedirectPath(input);
  check(
    got === expected,
    `safeRedirectPath(${JSON.stringify(input)}) -> ${JSON.stringify(expected)}`,
    `got ${JSON.stringify(got)}`
  );
  // And the property that actually matters, asserted on the URL rather than on
  // the string: whatever we return, pasting it after the origin must not be
  // able to change the host.
  check(
    new URL(`${origin}${got}`).host === new URL(origin).host,
    `…and stays on ${new URL(origin).host}`,
    `resolved to ${new URL(`${origin}${got}`).host}`
  );
}

// ---------------------------------------------------------------------------
// 4. Security headers are declared
// ---------------------------------------------------------------------------
console.log("\nSecurity headers are configured");
const nextConfig = fs.readFileSync(path.join(webRoot, "next.config.js"), "utf8");
for (const header of [
  "frame-ancestors 'none'",
  "X-Frame-Options",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "Strict-Transport-Security",
  // Rupash's note 13 — the URLs must not be crawled or indexed. Nothing set
  // this until 2026-08-29: no header, no robots.txt, no meta tag. `/` redirects
  // to `/login`, which returns 200, and a crawler follows redirects — so the
  // indexable surface was a page whose metadata describes an internal AI system
  // beside an admin console at a guessable path.
  //
  // Asserted HERE rather than as a page test because a header on "/:path*"
  // covers pages, hand-built route-handler documents (/admin/roadmap,
  // /admin/architecture) and JSON (/api/health) alike — and covers the next
  // public route by existing rather than by somebody remembering.
  "X-Robots-Tag",
  "noindex",
]) {
  check(nextConfig.includes(header), `next.config.js declares ${header}`);
}

// ---------------------------------------------------------------------------
// 5. Optional: the deployed app refuses an unauthenticated caller
// ---------------------------------------------------------------------------
const liveIndex = process.argv.indexOf("--live");
if (liveIndex !== -1 && process.argv[liveIndex + 1]) {
  const base = process.argv[liveIndex + 1].replace(/\/$/, "");
  console.log(`\nUnauthenticated requests to ${base}`);
  const paths = [
    ...walk(path.join(webRoot, "app", "admin"), "page.tsx").map((f) =>
      "/" + path.relative(path.join(webRoot, "app"), path.dirname(f)).replace(/\\/g, "/")
    ),
    ...walk(path.join(webRoot, "app", "api", "admin"), "route.ts").map((f) =>
      "/" + path.relative(path.join(webRoot, "app"), path.dirname(f)).replace(/\\/g, "/")
    ),
  ].filter((p) => !p.includes("["));

  for (const p of paths) {
    const res = await fetch(`${base}${p}`, { redirect: "manual" });
    const refused = res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400);
    check(refused, `${p} -> ${res.status}`, "expected 401, 403 or a redirect to /login");
  }
}


// ── 16.F.53 — A SCREEN YOU CANNOT REACH IS A SCREEN THAT DOES NOT EXIST ─────
//
// Rupash, 2026-09-01: *"/admin/teaching --> I can't see this page in the
// backend left navigation."* The immediate cause was an undeployed build, but
// checking it found the durable one: the sidebar and the command palette keep
// SEPARATE hardcoded lists, and the palette had drifted seven screens behind —
// Websites, Renewals, Ticket synthesis, Signals, Architecture, Roadmap and
// Teaching were all in the sidebar and none was typeable.
//
// THE COMPARISON IS ON HREFS, NEVER LABELS. The palette's own header explains
// why the two lists are separate, and that reasoning is about WORDING: "syncs"
// is what somebody types, "Connections & syncs" is what a sidebar should read.
// Coverage is a different claim from wording, and it is the one that had
// silently stopped being true.
//
// This is the same omission shape the rest of this suite is built around: the
// failure is a missing entry, so the assertion has to be about absence.
console.log("\nEvery sidebar destination is also reachable by typing");
{
  const shell = fs.readFileSync(path.join(webRoot, "components/admin/app-shell.tsx"), "utf8");
  const palette = fs.readFileSync(path.join(webRoot, "components/admin/command-palette.tsx"), "utf8");

  // NavItem literals only — `{ href: "…", label: "…", icon: … }`. Matching a
  // bare `href:` would also pick up the sign-out link and any future <Link>,
  // and a check that fails on things that are not navigation is one somebody
  // switches off.
  const navHrefs = [...shell.matchAll(/\{\s*href:\s*"([^"]+)",\s*label:\s*"[^"]*",\s*icon:/g)].map((m) => m[1]);
  const paletteHrefs = new Set([...palette.matchAll(/\{\s*href:\s*"([^"]+)",\s*label:/g)].map((m) => m[1]));

  // CP8, again: an empty left side passes vacuously and would turn this into a
  // check that can never fail. Assert the extraction worked before trusting it.
  check(navHrefs.length >= 20, `the sidebar parse found ${navHrefs.length} destinations`,
    "if this drops to zero the comparison below passes while checking nothing");

  const missing = navHrefs.filter((h) => !paletteHrefs.has(h));
  check(missing.length === 0, "no sidebar destination is missing from the command palette",
    missing.length ? `not typeable: ${missing.join(", ")}` : undefined);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
