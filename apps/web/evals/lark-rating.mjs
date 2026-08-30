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
