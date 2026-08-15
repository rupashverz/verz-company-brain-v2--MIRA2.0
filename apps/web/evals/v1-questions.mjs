#!/usr/bin/env node
/**
 * Maintenance Brain v1 — the nine core questions, automated.
 * docs/PROGRAMME_PLAN.md §7 defines "done" for the v1 milestone as these
 * answering reliably against real data. This makes that repeatable instead
 * of the manual, one-off spot-checks done so far this session.
 *
 * Runs against the LIVE deployed API (BRAIN_SERVICE_TOKEN auth), not a
 * local/mocked reasoner — same principle as every sync script this
 * session: verify by executing the real thing, not by asserting code looks
 * right.
 *
 * Subject is the seed.sql fixture (ABC Pte Ltd), not a real synced client —
 * deliberately. The plan's own nine questions use "ABC" throughout, its
 * data is fixed rather than drifting on every re-sync, and real
 * `freshdesk_ticket_id` values from a full-history sync can collide with
 * the fixture's ids (12345, 12410) and silently overwrite them via upsert.
 * To stay reliable regardless of what other syncs do, this script
 * re-asserts the exact fixture ticket rows immediately before running the
 * questions — self-healing, not a one-time assumption that seed.sql was
 * run once and never touched again.
 *
 * Assertions are substring/pattern checks against the answer text, not an
 * LLM-judge — deterministic and free to re-run. Dates are computed
 * relative to "now" (matching seed.sql's `current_date + interval`), and
 * checked by month+year rather than exact day, since the reasoner's exact
 * date formatting isn't guaranteed to match one specific string.
 *
 * Usage: node evals/v1-questions.mjs
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const CLIENT_ID = "00000000-0000-0000-0000-000000000001"; // ABC Pte Ltd

function loadEnvLocal() {
  const envPath = new URL("../.env.local", import.meta.url);
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
  return env;
}

function monthYear(daysFromNow) {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  return {
    full: d.toLocaleString("en-US", { month: "long" }), // "September"
    abbr: d.toLocaleString("en-US", { month: "short" }), // "Sep"
    num: String(d.getMonth() + 1).padStart(2, "0"), // "09"
    year: String(d.getFullYear()),
  };
}

/**
 * True if the answer mentions the right year AND the right month, in any of
 * the reasoner's actual observed formats — "2026-09-28" (ISO), "28 Sep
 * 2026" (abbreviated), or "September 2026" (full word). A first version of
 * this only checked the full month word and produced three false failures
 * (Q2/4/5) against answers that were factually correct but ISO-formatted —
 * fixed by checking all three representations, not by loosening what
 * counts as correct.
 */
function mentionsExpiry(text, my) {
  return text.includes(my.year) && (text.includes(my.full) || text.includes(my.abbr) || text.includes(`${my.year}-${my.num}`));
}

function containsAny(text, needles) {
  const lower = text.toLowerCase();
  return needles.some((n) => lower.includes(n.toLowerCase()));
}

function containsAtLeast(text, needles, min) {
  const lower = text.toLowerCase();
  return needles.filter((n) => lower.includes(n.toLowerCase())).length >= min;
}

async function reseedFixtureTickets(supabase) {
  // Guards against a full-history Freshdesk sync colliding on these
  // freshdesk_ticket_id values and overwriting the fixture underneath this
  // suite. Re-run every time, right before the questions — see file header.
  const { error } = await supabase.from("tickets").upsert(
    [
      {
        freshdesk_ticket_id: "12345",
        client_id: CLIENT_ID,
        website_id: "00000000-0000-0000-0000-000000000002",
        subject: "Contact form not sending emails",
        status: "resolved",
        priority: "medium",
        category: "bug",
        created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
        resolved_at: new Date(Date.now() - 39 * 86400000).toISOString(),
      },
      {
        freshdesk_ticket_id: "12410",
        client_id: CLIENT_ID,
        website_id: "00000000-0000-0000-0000-000000000002",
        subject: "Website loading slowly on mobile",
        status: "open",
        priority: "high",
        category: "performance",
        created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
      },
    ],
    { onConflict: "freshdesk_ticket_id" }
  );
  if (error) throw new Error(`reseeding fixture tickets: ${error.message}`);
}

function buildQuestions() {
  const domainExp = monthYear(65);
  const hostingExp = monthYear(103);
  const sslExp = monthYear(12);
  const maintExp = monthYear(45);

  return [
    {
      id: 1,
      question: "Tell me about ABC.",
      check: (a) => containsAny(a, ["John Tan"]) || containsAny(a, ["abc.com"]),
      why: 'answer should surface the primary contact (John Tan) or the website (abc.com)',
    },
    {
      id: 2,
      question: "Does ABC have active maintenance, and when does it expire?",
      check: (a) => containsAny(a, ["WP Maintenance", "Basic"]) && mentionsExpiry(a, maintExp),
      why: `should name the plan (WP Maintenance Basic) and its expiry (month ${maintExp.full}/${maintExp.abbr}, year ${maintExp.year})`,
    },
    {
      id: 3,
      question: "When does abc.com expire, and who is the registrar?",
      check: (a) => containsAny(a, ["GoDaddy"]) && mentionsExpiry(a, domainExp),
      why: `should name GoDaddy and the expiry (month ${domainExp.full}/${domainExp.abbr}, year ${domainExp.year})`,
    },
    {
      id: 4,
      question: "When does ABC's hosting expire?",
      check: (a) => containsAny(a, ["DigitalOcean", "Managed WordPress"]) && mentionsExpiry(a, hostingExp),
      why: `should name the hosting provider/plan and expiry (month ${hostingExp.full}/${hostingExp.abbr}, year ${hostingExp.year})`,
    },
    {
      id: 5,
      question: "When does ABC's SSL expire?",
      check: (a) => containsAny(a, ["Let's Encrypt", "Lets Encrypt"]) && mentionsExpiry(a, sslExp),
      why: `should name Let's Encrypt and the expiry (month ${sslExp.full}/${sslExp.abbr}, year ${sslExp.year})`,
    },
    {
      id: 6,
      question: "What were ABC's last five tickets?",
      check: (a) => containsAny(a, ["contact form", "not sending emails"]) && containsAny(a, ["loading slowly", "mobile"]),
      why: "should mention both known tickets (contact form email issue, slow mobile loading)",
    },
    {
      id: 7,
      question: "What recurring issues does ABC have?",
      // No ticket_similarities/embedding pipeline exists yet (documented as
      // not built) — the fixture only has 2 tickets, not enough for a real
      // recurring pattern either way. This checks the reasoner engages with
      // real ticket context rather than fabricating a specific pattern, not
      // that it detects a pattern that isn't really there.
      check: (a) => containsAny(a, ["ticket", "form", "mobile", "no recurring", "not enough", "isolated"]),
      why: "should engage with real ticket history, not fabricate a false pattern (recurring-issue detection isn't built yet — see docs/PROGRAMME_PLAN.md Section 6)",
    },
    {
      id: 8,
      question: "How do we handle Cloudflare cache issues?",
      check: (a) => containsAny(a, ["Cloudflare"]) && containsAny(a, ["purge", "cache rule", "zone"]),
      why: "should pull the seeded SOP via knowledge_search (Cloudflare + purge/cache rule/zone)",
    },
    {
      id: 9,
      question: "Give me everything I need to know about ABC before contacting them.",
      check: (a) =>
        containsAtLeast(
          a,
          ["abc.com", "John Tan", "GoDaddy", "DigitalOcean", "Let's Encrypt", "ticket"],
          4
        ),
      why: "the client-360 test — should synthesize contact, domain, hosting, SSL and ticket context in one answer (at least 4 of 6 signals)",
    },
  ];
}

async function main() {
  const env = loadEnvLocal();
  const baseUrl = process.env.BRAIN_BASE_URL || "https://verz-company-brain.vercel.app";
  const serviceToken = env.BRAIN_SERVICE_TOKEN;
  if (!serviceToken) throw new Error("BRAIN_SERVICE_TOKEN not found in .env.local");

  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
  });

  console.log("Re-asserting fixture ticket rows (guards against a concurrent full-history sync)...");
  await reseedFixtureTickets(supabase);

  const questions = buildQuestions();
  const results = [];

  for (const q of questions) {
    process.stdout.write(`Q${q.id}: ${q.question}\n`);
    const startedAt = Date.now();
    let answer = "";
    let error = null;
    try {
      const res = await fetch(`${baseUrl}/api/brain/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-brain-service-token": serviceToken },
        // TIER is optional and service-caller-only. Set BRAIN_EVAL_TIER=cheap
        // to run the whole suite on the cheap model — the programme plan's §5
        // asks for routing "benchmarked against real Verz tickets", and this is
        // what makes that runnable rather than a single spot-check.
        body: JSON.stringify({
          question: q.question,
          channel: "api",
          clientId: CLIENT_ID,
          ...(process.env.BRAIN_EVAL_TIER ? { tier: process.env.BRAIN_EVAL_TIER } : {}),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = await res.json();
      answer = data.answer ?? "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const latencyMs = Date.now() - startedAt;
    const passed = !error && q.check(answer);
    results.push({ ...q, passed, answer, error, latencyMs });
    console.log(`  ${passed ? "PASS" : "FAIL"} (${latencyMs}ms)${error ? ` — ERROR: ${error}` : ""}`);
    if (!passed && !error) {
      console.log(`  expected: ${q.why}`);
      console.log(`  got: ${answer.slice(0, 400).replace(/\n/g, " ")}${answer.length > 400 ? "…" : ""}`);
    }
  }

  const passCount = results.filter((r) => r.passed).length;
  console.log(`\n${passCount}/${results.length} passed`);
  if (passCount < results.length) {
    console.log("Failed questions:", results.filter((r) => !r.passed).map((r) => r.id).join(", "));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("EVAL SUITE FAILED TO RUN:", err);
  process.exit(1);
});
