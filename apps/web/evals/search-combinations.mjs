#!/usr/bin/env node
/**
 * Search-coverage eval — proves the client search actually finds a client
 * by every route Rupash said staff really search by, not just the one or
 * two forms that happen to be tested by hand.
 *
 * His list, verbatim in intent:
 *   company name (full name, short name, etc)
 *   website URL — www / no www, http / https / neither, trailing slash or
 *     not, in every combination
 *   client name, client colleagues (people on the same @company-domain.com)
 *   project name (generally the company name)
 *   client email address
 *
 * Every case below is a REAL record in the live database, and each runs
 * against the deployed API — the same path a person or the Lark bot uses,
 * not a reimplementation of the query in this file. A test that rebuilt the
 * search logic locally would pass even if the deployed tool was broken.
 *
 * Result 2026-08-15: 16/16 passing against production.
 *
 * Usage:
 *   node evals/search-combinations.mjs [--base-url https://...]
 */

import { readFileSync } from "node:fs";

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

const env = loadEnvLocal();
const baseArg = process.argv.find((a) => a.startsWith("--base-url="));
// BRAIN_URL before the literal default. Every other script here already takes
// an env override; this one took only the CLI flag, so in a fork of this repo
// `npm run eval:search` ran its sixteen live queries against the ORIGINAL
// deployment and reported them as the fork's own result. A suite that silently
// measures a different system is worse than one that fails to run.
const BASE =
  (baseArg ? baseArg.split("=")[1] : null) ||
  env.BRAIN_URL ||
  "https://verz-company-brain.vercel.app";
const TOKEN = env.BRAIN_SERVICE_TOKEN;

/**
 * Each case: what we search by, and a substring the answer must contain to
 * count as "found the right client". Expectations are deliberately specific
 * company/person names, so a generic "I couldn't find anything" fails.
 */
const CASES = [
  // --- Website URL, every combination of protocol / www / trailing slash.
  // Ucommune is the case Rupash sent a screenshot of: the family's Domain
  // row is uclub.asia while the Hosting row's domain is ucommune.com.sg.
  { label: "URL bare", query: "ucommune.com.sg", expect: /ucommune/i },
  { label: "URL www.", query: "www.ucommune.com.sg", expect: /ucommune/i },
  { label: "URL https://", query: "https://ucommune.com.sg", expect: /ucommune/i },
  { label: "URL https://www.", query: "https://www.ucommune.com.sg", expect: /ucommune/i },
  { label: "URL http://", query: "http://ucommune.com.sg", expect: /ucommune/i },
  { label: "URL http://www.", query: "http://www.ucommune.com.sg", expect: /ucommune/i },
  { label: "URL trailing slash", query: "ucommune.com.sg/", expect: /ucommune/i },
  { label: "URL https://www. + slash", query: "https://www.ucommune.com.sg/", expect: /ucommune/i },

  // --- The OTHER domain in the same Lark family must find the same client.
  // This is the multi-domain-family concept: one company, a domain line and
  // a hosting line carrying two different domains.
  { label: "sibling domain in same family", query: "uclub.asia", expect: /ucommune|uclub/i },
  { label: "sibling domain www + slash", query: "https://www.uclub.asia/", expect: /ucommune|uclub/i },

  // --- Company name, full and short.
  { label: "company full name", query: "Action Community for Entrepreneurship", expect: /action community|ace/i },
  { label: "company short name", query: "Ucommune", expect: /ucommune/i },

  // --- Contact person's name (Laravel often stores this AS the client name).
  { label: "contact person name", query: "Suryadi", expect: /beauty language|suryadi/i },

  // --- Client email address, and a colleague on the same company domain.
  { label: "client email address", query: "suryadi@beautylanguage.com", expect: /beauty language|suryadi/i },
  { label: "colleague on same @domain", query: "jacelyn@beautylanguage.com", expect: /beauty language|suryadi|jacelyn/i },

  // --- Project name (Laravel's project_name, often the company name).
  { label: "project name", query: "Special needs", expect: /special needs|karyn/i },

  // --- The three shapes a real trace showed failing, 2026-08-16.
  //
  // Someone asked about "Sree Narayana Mission" and MIRA tried five searches
  // and gave up. The client was there the whole time: `sreenarayanamission.org`
  // in `websites`, three contacts at `@snm.org.sg`, project filed as
  // "Sree SNM" — and the client record itself named "Nishani", because
  // Laravel's client_name is a contact person. Not one of the words the asker
  // used appeared in any searchable NAME field. Only the domain had them.
  //
  // Found by reading the tool trace, which is exactly what tracing was built
  // for. These three cases are here so it cannot come back.
  {
    label: "company name IS the domain, spaces removed",
    query: "Sree Narayana Mission",
    expect: /sree|narayana|nishani|snm/i,
  },
  {
    label: "partial name against the domain",
    query: "Sree Narayana",
    // NOT a bare name check. The first version of this case passed on the
    // answer "I couldn't find any client matching Sree Narayana — the closest
    // result was a different client (Nishani), but that's not the name you
    // asked for", because the word "Nishani" appears in it. The search had
    // worked; the model discarded the result. An assertion that a refusal can
    // satisfy is not an assertion.
    expect: /sree|narayana|nishani|snm/i,
    reject: /couldn't find|could not find|no match|not in our|don't have any|do not have any/i,
  },
  {
    // The email domain on its own. Before the fix, a bare domain was only
    // matched against websites and project urls — never against contact
    // emails — so the single most natural thing to type when you know the
    // organisation but not its website found nothing at all.
    label: "email domain alone (no @, no local part)",
    query: "snm.org.sg",
    expect: /sree|narayana|nishani|snm|jayasree/i,
  },
  // Rupash, 2026-08-17: asked about "CareCorner" and was told nothing was on
  // file. The client is there under project name "Care Corner", filed against
  // the contact Gabriel Yue. Migration 0057 + the despaced queries fix it.
  //
  // All four spellings are here on purpose. The bug was that de-spacing ran in
  // ONE direction only — a multi-word query was normalised so it could reach a
  // domain, a single-word query never was — and testing only the spelling that
  // already worked is exactly how that survived.
  {
    label: "one word, stored with a space (CareCorner -> Care Corner)",
    query: "CareCorner",
    expect: /care\s*corner|gabriel/i,
  },
  {
    label: "same name spaced, still found",
    query: "Care Corner",
    expect: /care\s*corner|gabriel/i,
  },
  {
    label: "all lower case, no space",
    query: "carecorner",
    expect: /care\s*corner|gabriel/i,
  },
  {
    label: "punctuation instead of a space",
    query: "Care-Corner",
    expect: /care\s*corner|gabriel/i,
  },
];

async function ask(question) {
  const res = await fetch(`${BASE}/api/brain/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-brain-service-token": TOKEN },
    body: JSON.stringify({ question }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body.answer ?? "";
}

async function main() {
  if (!TOKEN) throw new Error("BRAIN_SERVICE_TOKEN missing from .env.local");
  console.log(`Search-coverage eval against ${BASE}\n`);

  let passed = 0;
  const failures = [];

  for (const c of CASES) {
    const question = `Which Verz client is "${c.query}"? Name the client and their company.`;
    const started = Date.now();
    let answer = "";
    let error = null;
    // One retry: the reasoner's provider returns a transient 429 under load,
    // which is an infrastructure blip, not a search failure.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        answer = await ask(question);
        error = null;
        break;
      } catch (e) {
        error = e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 8000));
      }
    }
    const ms = Date.now() - started;

    if (error) {
      failures.push({ ...c, reason: `request failed: ${error.message}` });
      console.log(`  FAIL  ${c.label} — ${error.message}`);
      continue;
    }
    // `reject` exists because a positive-only check can be satisfied by a
    // refusal that happens to name the client while dismissing it: "the
    // closest result was a different client (Nishani), but that's not the name
    // you asked for" contains the expected word and is a failed answer. An
    // assertion a refusal can satisfy is not an assertion.
    const refused = c.reject?.test(answer) ?? false;
    if (c.expect.test(answer) && !refused) {
      passed++;
      console.log(`  PASS  ${c.label} (${ms}ms)`);
    } else {
      const reason = refused
        ? `found the client and then dismissed it (matched ${c.reject})`
        : `answer did not match ${c.expect}`;
      failures.push({ ...c, reason, answer: answer.slice(0, 200) });
      console.log(`  FAIL  ${c.label} — ${reason}, got: ${answer.slice(0, 140).replace(/\n/g, " ")}`);
    }
  }

  console.log(`\n${passed}/${CASES.length} passed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error("EVAL FAILED:", err);
  process.exit(1);
});
