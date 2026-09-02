/**
 * 👍 / 👎 ON THE LARK ANSWER CARD — the properties that make it safe.
 *
 *   node evals/lark-rating.mjs
 *
 * Rupash, 2026-08-30: *"Mira-lark -> can also use 👍/👎 buttons to rate"*.
 *
 * Built because the rating filter added for 2.11.2.4 found that **zero of
 * 1,893 answers had ever been rated** — not for want of a mechanism, but
 * because the only surface with buttons (`mira-web`, 23 turns) is not where the
 * people are (`mira-lark`, 206). This suite guards the four things that would
 * turn the fix back into a broken promise.
 *
 * Offline: pure functions over a card object, no network and no credentials, so
 * it runs in CI and in the pre-push hook like the rest of the card suite.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { answerCard, ratedCard, ratingActions, cardFitsInPatch } = await import(
  "../lib/integrations/lark-card.ts"
);

const here = path.dirname(fileURLToPath(import.meta.url));
const WEBHOOK = path.resolve(here, "../app/api/integrations/lark/webhook/route.ts");

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function section(t) {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
}

const CONV = "11111111-2222-3333-4444-555555555555";
const actionsOf = (c) => c.elements.filter((e) => e && e.tag === "action");
const buttonsOf = (c) => actionsOf(c).flatMap((a) => a.actions ?? []);

console.log("LARK ANSWER-CARD RATING");
console.log("═".repeat(78));

// ── 1. THE SAFETY PROPERTY: no id, no buttons ───────────────────────────────
section("§1  A button that could not record anything is never rendered");

const withId = answerCard("Hosting expires on 17 Oct 2026.", { conversationId: CONV });
const withoutId = answerCard("Hosting expires on 17 Oct 2026.");
ok("an answer WITH a conversation id gets two buttons", buttonsOf(withId).length === 2,
  buttonsOf(withId).map((b) => b.text?.content).join(" / "));
ok("an answer with NO conversation id gets none", actionsOf(withoutId).length === 0,
  "a refusal or an errored turn has no row to attach an opinion to");
for (const empty of [null, undefined, "", "   "]) {
  ok(`…and ${JSON.stringify(empty)} counts as none`, ratingActions(empty).length === 0);
}

// ── 2. THE PAYLOAD CARRIES WHAT, NEVER WHO ──────────────────────────────────
section("§2  The value payload says what to rate, never who rated");

const values = buttonsOf(withId).map((b) => b.value);
ok("both buttons carry kind=rate and the conversation id",
  values.every((v) => v.kind === "rate" && v.conversation_id === CONV),
  JSON.stringify(values[0]));
ok("one is +1 and the other is -1, with nothing in between",
  values.map((v) => v.rating).sort((a, b) => a - b).join(",") === "-1,1",
  values.map((v) => v.rating).join(" / "));
// The whole reason this is asserted: `value` is echoed back by the CLIENT, so
// anything identity-shaped in it would be a self-declared identity on the way
// in. The handler must take the person from Lark's own `operator`.
const serialised = JSON.stringify(values);
ok("no identity field rides along in the payload",
  !/open_id|employee|user_id|union_id|email/i.test(serialised),
  serialised);

// ── 3. RATING REPLACES THE BUTTONS ──────────────────────────────────────────
section("§3  Once rated, the buttons are gone and the record is visible");

const rated = ratedCard("Hosting expires on 17 Oct 2026.", -1, "Maria");
ok("the rated card has no buttons left", buttonsOf(rated).length === 0,
  "a button that stays tappable after a press invites a second press that changes nothing");
const ratedText = JSON.stringify(rated);
ok("it says which way it went, and who", /marked wrong/.test(ratedText) && /Maria/.test(ratedText));
ok("the original answer survives the replacement", /17 Oct 2026/.test(ratedText));
ok("a 👍 reads differently from a 👎",
  /marked helpful/.test(JSON.stringify(ratedCard("x", 1, "Maria"))));

// ── 3b. THE DOWNVOTE ASKS FOR THE CORRECT ANSWER (16.F.53) ──────────────────
section("§3b  A 👎 invites the correction the capture path is waiting for");

// THE ASYMMETRY IS THE ASSERTION. The text path has asked since 0051
// (feedbackAcknowledgement: "reply with what you expected instead"); the
// BUTTON path never did, and the button is the one on every card. So
// proposeCorrection — armed by a downvote since 16.F.39 — sat waiting for a
// reply nobody had been invited to write, which is why teaching_corrections
// held zero rows.
ok("a 👎 asks the person what it should have said",
  /reply in this thread/i.test(ratedText),
  "the capture window opens on the downvote and closes in 30 minutes; an un-asked-for reply never comes");
ok("…and says the correction is reviewed, not applied",
  /review/i.test(ratedText) && /approve/i.test(ratedText),
  "asking somebody for effort without saying where it goes is how a channel stays empty");
ok("…and names the window rather than implying it",
  /30 minutes/.test(ratedText),
  "a reply after FEEDBACK_WINDOW_MINUTES is silently not captured");
ok("a 👍 does NOT ask for a correction",
  !/reply in this thread/i.test(JSON.stringify(ratedCard("x", 1, "Maria"))),
  "an ask on the helpful path is noise, and the negative case is what proves the ask is conditional");

// ── 3c. THE REVIEW QUEUE CAN SAY NO (16.F.53) ───────────────────────────────
section("§3c  A proposal has an exit other than approval");

// A queue whose only exit is "yes" is not a review step, it is a delay in
// front of an automatic write. 16.F.39 shipped applyCorrectionId and no way
// to decline, so clearing a proposal a reviewer disagreed with meant applying
// it.
const teachingRoute = fs.readFileSync(
  new URL("../app/api/admin/teaching/route.ts", import.meta.url), "utf8");
ok("the route accepts a rejection", /rejectCorrectionId/.test(teachingRoute));
ok("…and refuses one carrying no reason",
  /rejectReason is required/.test(teachingRoute),
  "a cleared queue with no reasons cannot be told from a queue somebody found annoying");
ok("…and re-asserts the status in the WHERE clause, not only in the read",
  /\.eq\("status", "queued"\)/.test(teachingRoute),
  "two reviewers with the page open would otherwise both pass the read and both write");
ok("…and audits the decision",
  /writeAuditLog/.test(teachingRoute),
  "CLAUDE.md names writeAuditLog as belonging on every AI-initiated write");

// THE SCREEN EXISTS. The defect this item fixes was a table with no reader —
// the same shape as client.money gating nothing for two days.
ok("an admin screen renders the queue",
  fs.existsSync(new URL("../app/admin/teaching/page.tsx", import.meta.url)),
  "teaching_corrections had an API route and a Lark producer and no screen at all");


// ── 4. IT STILL HAS TO FIT ──────────────────────────────────────────────────
section("§4  Buttons do not push a real answer past Lark's patch limit");

ok("a long-but-real answer with buttons still fits",
  cardFitsInPatch(answerCard("A".repeat(2000), { conversationId: CONV })),
  "median answer is 296 chars; 2,000 is far above it");
ok("and the limit still bites when it should",
  !cardFitsInPatch(answerCard("A".repeat(40_000), { conversationId: CONV })),
  "a check that can never fail is one nobody trusts");

// ── 5. THE HANDLER IS REACHED, AND REACHED FIRST ────────────────────────────
section("§5  The webhook handles the action before it looks for a message");

const src = fs.readFileSync(WEBHOOK, "utf8");
const actionAt = src.indexOf('eventType === "card.action.trigger"');
const messageAt = src.indexOf("const message = body.event?.message");
ok("the webhook has a card.action.trigger branch", actionAt !== -1);
ok("…and it runs BEFORE the message path", actionAt !== -1 && messageAt !== -1 && actionAt < messageAt,
  "a card action carries no `message`, so reaching the text path would drop it as 'not text'");
ok("the presser is taken from the event operator, not from the payload",
  /operator\?\.open_id/.test(src),
  "action.value is client-supplied on the way back");
ok("it responds in the same request rather than via waitUntil",
  /return NextResponse\.json\(await handleCardRating\(/.test(src),
  "the response IS the toast and the card update; deferring returns an empty 200 and the button looks dead");

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
assert.equal(typeof pass, "number");
process.exitCode = fail === 0 ? 0 : 1;

/**
 * ── BOTH DELIVERY SHAPES, BECAUSE THE APP IS SUBSCRIBED TO BOTH ───────────
 *
 * Lark lists card callbacks separately from events, and MIRA 2.0 carries
 * `card.action.trigger` (v2) AND `card.action.trigger_v1` (legacy). Lark picks
 * which to send; the endpoint does not get to assume.
 *
 * The legacy shape has NO header and NO `event`, so the v2-only branch never
 * ran for it: an authenticated press fell past every handler and was acked as
 * an unrecognised message. **A button that records nothing is worse than no
 * button** — it takes a real opinion and drops it silently.
 *
 * Read as text, because the route reaches for the `@/lib` alias raw Node
 * cannot resolve. What is asserted is the DISCRIMINATOR and the identity rule,
 * which are the two things a rewrite could quietly break.
 */
{
  const routeSrc = readFileSync(
    new URL("../app/api/integrations/lark/webhook/route.ts", import.meta.url),
    "utf8"
  );
  section("Both card delivery shapes");

  ok(
    "the legacy shape is detected at all",
    /const legacyCard = !body\.header && typeof \(body as \{ action\?: unknown \}\)\.action === "object"/.test(routeSrc),
    "no header plus a top-level `action` is what a v1 card callback looks like"
  );
  ok(
    "the card branch fires on EITHER shape",
    /if \(eventType === "card\.action\.trigger" \|\| legacyCard\)/.test(routeSrc),
    "v2 by event_type, legacy by shape"
  );
  ok(
    "the legacy fallback takes the presser from Lark's own top-level open_id",
    /operator: \{ open_id: flat\.open_id \}/.test(routeSrc),
    "Lark fills this in; it is the legacy equivalent of event.operator.open_id"
  );
  ok(
    "identity is NEVER read from action.value, in either shape",
    !/value\?\.(open_id|user_id|operator)/.test(routeSrc),
    "action.value is echoed back verbatim from the card and is client-supplied — 6.15.6.7"
  );
  ok(
    "the v2 path is unchanged when a header IS present",
    /const ev = \(body\.event as/.test(routeSrc),
    "the fallback applies only when body.event is absent"
  );
}
