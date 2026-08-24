#!/usr/bin/env node
/**
 * FETCH ONE TICKET BODY FROM FRESHDESK, AND SAY WHAT IT COST — ROADMAP 16.E.6.
 *
 * The item states the constraint that makes this script exist: **tickets carry
 * no body text by design.** `tickets` holds subject, status, category, dates
 * and the resolved client — never `description`. That was the right call
 * (CLAUDE.md, on `tool_calls`: "summaries, never payloads … same rule as
 * Freshdesk ticket bodies"), and it means synthesis has to go and get the text
 * per selected ticket.
 *
 * WHAT THIS SCRIPT IS FOR, AND WHAT IT REFUSES TO BE. It establishes that the
 * per-ticket fetch works against the live Freshdesk tenant and measures what a
 * body actually costs — latency, bytes, and the rate-limit headroom the API
 * itself reports. It is **capped at --max (default 3) tickets per run and will
 * not go higher**, because the one thing 16.E.6 must not do by accident is pull
 * 17,972 bodies: that is the bulk store the schema deliberately does not have.
 * The cap is a hard exit, not a default somebody can raise with a flag.
 *
 * READ-ONLY IN BOTH DIRECTIONS. It reads `v_ticket_corpus` to pick a ticket and
 * GETs from Freshdesk. It writes nothing to either.
 *
 *   node scripts/synthesis-fetch.mjs --ticket 17722
 *   node scripts/synthesis-fetch.mjs --subject "receipt"     # pick by subject
 *   node scripts/synthesis-fetch.mjs --ticket 17722 --json   # for the eval
 *
 * WHY IT PRINTS THE RATE-LIMIT HEADERS. Freshdesk returns X-RateLimit-Total,
 * -Remaining and -UsedCurrentRequest on every response, and those are the real
 * budget for any future bulk pass. Reasoning about the cost of 1,120 fetches
 * from a number in a blog post is how an estimate becomes a fact nobody
 * measured; this prints what the tenant actually says.
 */
import { v2Client, loadEnvLocal } from "./corpus-measure.mjs";

const HARD_CAP = 5;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

/**
 * Strip HTML to text the way a synthesis prompt would see it.
 *
 * `description_text` IS NOT RELIABLY PLAIN TEXT, and finding that out cost the
 * first run of this script. Freshdesk documents it as the text rendering of
 * `description`, and for ticket 17722 it came back holding a full XHTML email —
 * doctype, `<head>`, `<style>` and all — 17,447 characters of which perhaps 300
 * are words. Trusting the field name would put a stylesheet into a synthesis
 * prompt. So the shape is checked rather than the field: anything still
 * carrying markup goes through here whichever field it came from.
 *
 * `<style>`, `<script>` and `<head>` are dropped WHOLE, not tag-stripped. Tag
 * stripping alone leaves the CSS body behind as prose, which is the failure
 * that looks like it worked.
 */
export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\s*(br|\/p|\/div|\/tr|\/h[1-6])\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * One ticket, with the cost of getting it.
 *
 * The error is thrown rather than returned as an empty body: a 404 and an empty
 * description are different facts, and the shape this repo keeps being bitten
 * by is the second one arriving dressed as the first.
 */
export async function fetchTicket(env, freshdeskId) {
  const domain = env.FRESHDESK_DOMAIN;
  const key = env.FRESHDESK_API_KEY;
  if (!domain || !key) throw new Error("FRESHDESK_DOMAIN / FRESHDESK_API_KEY not set");
  const auth = "Basic " + Buffer.from(`${key}:X`).toString("base64");
  const url = `https://${domain}/api/v2/tickets/${encodeURIComponent(freshdeskId)}`;

  const started = Date.now();
  const res = await fetch(url, { headers: { Authorization: auth } });
  const raw = await res.text();
  const ms = Date.now() - started;

  if (!res.ok) throw new Error(`GET /tickets/${freshdeskId} -> ${res.status} ${raw.slice(0, 200)}`);
  const ticket = JSON.parse(raw);
  // Prefer description_text, but check the SHAPE, not the field name — see
  // htmlToText. `<!` catches the doctype 17722 arrives with.
  const preferred = ticket.description_text?.trim() ? ticket.description_text : ticket.description;
  const looksLikeMarkup = /<\s*(!|\/?[a-z])/i.test(String(preferred ?? ""));
  const text = looksLikeMarkup ? htmlToText(preferred) : String(preferred ?? "").trim();

  return {
    freshdeskId: String(freshdeskId),
    subject: ticket.subject ?? null,
    text,
    ms,
    bytes: Buffer.byteLength(raw, "utf8"),
    rateLimit: {
      total: res.headers.get("x-ratelimit-total"),
      remaining: res.headers.get("x-ratelimit-remaining"),
      usedByThisCall: res.headers.get("x-ratelimit-usedcurrentrequest"),
      retryAfter: res.headers.get("retry-after"),
    },
  };
}

async function main() {
  const env = loadEnvLocal();
  const max = Math.min(Number(arg("max", "3")), HARD_CAP);
  const wantJson = process.argv.includes("--json");

  let ids = [];
  const one = arg("ticket");
  if (one) {
    ids = [one];
  } else {
    const sb = v2Client(env);
    let q = sb.from("v_ticket_corpus").select("freshdesk_ticket_id, subject").limit(max);
    const subject = arg("subject");
    if (subject) q = q.ilike("subject", `%${subject}%`);
    const { data, error } = await q;
    // Unchecked, a bad column name here reads as "no tickets" (CLAUDE.md).
    if (error) throw new Error(`v_ticket_corpus: ${error.message}`);
    ids = (data ?? []).map((r) => r.freshdesk_ticket_id);
  }

  if (ids.length > HARD_CAP) throw new Error(`refusing: ${ids.length} tickets, cap is ${HARD_CAP}. This script is a probe, not a bulk fetcher.`);

  const out = [];
  for (const id of ids) {
    out.push(await fetchTicket(env, id));
  }

  if (wantJson) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  for (const t of out) {
    console.log(`\nticket ${t.freshdeskId}  ${t.ms}ms  ${t.bytes} bytes  body ${t.text.length} chars`);
    console.log(`  subject: ${t.subject}`);
    console.log(`  rate limit: total ${t.rateLimit.total}, remaining ${t.rateLimit.remaining}, used by this call ${t.rateLimit.usedByThisCall}`);
    console.log(`  ---- first 600 chars of body ----`);
    console.log(t.text.slice(0, 600).split("\n").map((l) => `  | ${l}`).join("\n"));
  }

  if (out.length) {
    const avgMs = Math.round(out.reduce((s, t) => s + t.ms, 0) / out.length);
    const avgChars = Math.round(out.reduce((s, t) => s + t.text.length, 0) / out.length);
    console.log(`\nMEASURED COST PER BODY: ${avgMs}ms, ${avgChars} chars (~${Math.round(avgChars / 4)} tokens) over ${out.length} ticket(s).`);
  }
}

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  await main();
}
