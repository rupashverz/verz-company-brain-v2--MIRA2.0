import { NextRequest, NextResponse } from "next/server";
import { ASSISTANT_NAME } from "@/lib/assistant-name";
import { BUILT_IN_ASSISTANT_KEY } from "@/lib/brain/assistant-config";
import { settingOrEnv, refreshSettings } from "@/lib/settings";
import { waitUntil } from "@vercel/functions";
import { supabaseService } from "@/lib/supabase";
import {
  replyToMessage,
  sendMessage,
  getLarkUser,
  isActiveInLark,
  getChatName,
  leaveChat,
  getBotOpenId,
  sendInteractiveCardReply,
  patchInteractiveCard,
} from "@/lib/integrations/lark";
import {
  acknowledgementLine,
  answerCard,
  ratedCard,
  progressCard,
} from "@/lib/integrations/lark-card";
import { streamAnswerOntoCard } from "@/lib/integrations/lark-answer-stream";
import { resolveIdentity, can } from "@/lib/brain/access";
import {
  detectFeedback,
  findRateableConversation,
  recordFeedback,
  feedbackAcknowledgement,
  feedbackWindowStart,
} from "@/lib/brain/feedback";
import { placeRefusalMessage } from "@/lib/brain/refusals";
import { resolveDoor, larkChannelConfig, superAdminOpenIds } from "@/lib/brain/channels";
import { safeCompare } from "@/lib/auth";

export const dynamic = "force-dynamic";
// The ack returns in milliseconds, but the work that continues after it can
// run for the length of a multi-tool question plus the model's reply.
export const maxDuration = 120;

/**
 * POST /api/integrations/lark/webhook — the Maintenance Agent in Lark chat.
 *
 * An employee @-mentions the bot, this receives the event, and the answer is
 * posted back into the same thread.
 *
 * THE 3-SECOND RULE, WHICH SHAPES THE WHOLE ROUTE
 *
 * Lark retries the webhook if it does not get a 200 within THREE SECONDS. A
 * real question takes 20–40 seconds to answer — several tool calls against
 * Supabase plus model time. The previous version of this route awaited the
 * full answer before responding, so it was guaranteed to be retried, and
 * every question would have been answered two or three times in the chat.
 *
 * So: acknowledge first, work afterwards. `waitUntil` keeps the function
 * alive after the response is sent, which is the supported way to do this on
 * Vercel — returning early without it means the work is killed mid-flight.
 *
 * Acking fast is necessary but NOT sufficient: Lark can still redeliver an
 * event. The actual guarantee is the INSERT into `lark_events`, whose primary
 * key is the event id. A duplicate delivery loses the insert race and stops.
 * Checking-then-writing would leave a gap where two concurrent retries both
 * read "unseen" and both answer.
 */

interface LarkMessageEvent {
  schema?: string;
  header?: { event_id?: string; event_type?: string; token?: string };
  event?: {
    message?: {
      message_id?: string;
      chat_id?: string;
      /** "p2p" for a direct message, "group" for a chat. */
      chat_type?: string;
      message_type?: string;
      content?: string;
      /**
       * Who was @-mentioned. `id.open_id` is the load-bearing field: it is how
       * a group message is checked for whether MIRA was the one being asked.
       * `name` is decoration and must never be the thing compared — see
       * `getBotOpenId`.
       */
      mentions?: Array<{ key?: string; name?: string; id?: { open_id?: string } }>;
      /**
       * Threading. `root_id` is the message that STARTED the thread, which for
       * a MIRA thread is the question somebody asked her — the same value
       * `lark_events.message_id` already holds. `parent_id` is the message
       * being replied to directly, one level up.
       *
       * Both are absent on a message that is not a reply, and that absence is
       * load-bearing rather than incidental: it is what makes the feedback
       * exception below fail closed.
       */
      root_id?: string;
      parent_id?: string;
    };
    sender?: { sender_id?: { open_id?: string; union_id?: string; user_id?: string } };
  };
  // v1 (legacy) shape
  type?: string;
  challenge?: string;
  token?: string;
}

/**
 * How long a thread MIRA answered stays addressed to her, for the person who
 * asked it — see the exception inside the mention gate below.
 *
 * MEASURED, and the sample is small enough that saying so is part of the
 * answer. Across the 6 same-person thread follow-ups on record (2026-09-02)
 * the median gap was 5.7 minutes and the longest 107; **30 minutes — the
 * feedback window, the obvious value to reuse — would have dropped 2 of the
 * 6**, and 4 hours covers all of them. It is deliberately NOT
 * `FEEDBACK_WINDOW_MINUTES`, because it answers a different question: "am I
 * still talking to MIRA" outlives "was that answer right".
 *
 * AND THE SAMPLE IS CENSORED, which is the half worth writing down. Those 6
 * are follow-ups that GOT THROUGH, meaning their sender did tag MIRA. Every
 * follow-up that hit the bug this constant exists to fix was dropped before
 * the event claim and left no row at all, so the real distribution of intended
 * follow-ups cannot be read off this table — the same blindness the 2026-08-18
 * feedback gap had, for exactly the same reason. Revisit once rows exist that
 * could only have arrived by this path.
 */
const THREAD_FOLLOW_UP_WINDOW_MINUTES = 240;

function threadFollowUpWindowStart(): string {
  return new Date(Date.now() - THREAD_FOLLOW_UP_WINDOW_MINUTES * 60_000).toISOString();
}

/**
 * Strip the @-mention placeholders Lark puts in message text.
 *
 * Lark sends "@_user_1 when does abc.com expire?" with the real names in a
 * separate `mentions` array. Left in, the placeholder becomes part of the
 * question and the search tool hunts for a client called "@_user_1".
 */
function cleanQuestion(text: string): string {
  return text.replace(/@_user_\d+/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Leave a trace when a delivery is refused.
 *
 * Everything below the token check writes to `lark_events`; everything above
 * it used to write nothing at all. That made four completely different
 * situations look identical — Lark never called, Lark called with a token we
 * reject, Lark sent an encrypted payload, or something posted garbage — and
 * all four present to the user as "the bot said nothing". Diagnosing exactly
 * that cost a round trip, so it is recorded now.
 *
 * Keyed on the MINUTE rather than on the request, deliberately: this runs
 * before authentication, so it must not be a way for anyone who finds the URL
 * to grow the table. A flood collapses to one row per minute per reason,
 * because the second insert loses the same primary-key race that makes event
 * dedupe work. Failures here are swallowed — a diagnostic that can break the
 * endpoint is worse than no diagnostic.
 */
/**
 * ── IT RECORDS THE PAYLOAD'S SHAPE, AND ONLY ITS SHAPE (2026-09-02) ────────
 *
 * This used to record a reason and an event type, and on 2026-09-01 that was
 * not enough to answer a direct question. Six refusals read `bad_token:
 * event_type=unknown` — a token present, no `header.event_type`, no `type` —
 * which rules OUT a v2 `card.action.trigger` (that would have recorded its own
 * type) and is consistent with Lark's legacy card callback, with several other
 * things, and with a forged request. **Consistent with is not evidence of**,
 * and there was nothing stored to settle it.
 *
 * So the TOP-LEVEL KEY NAMES are recorded now. `open_id,token,action` and
 * `schema,header,event` are different senders at a glance, and the difference
 * is the whole diagnosis.
 *
 * **KEYS, NEVER VALUES.** A rejected payload is by definition unauthenticated
 * and may be hostile, and a real one carries a verification token and a
 * person's open_id. Logging values would put a live secret in a table the
 * console renders. Same rule `tool_calls` already follows — summaries, never
 * payloads — for a different reason and with the same result.
 *
 * ── AND THE DEDUPE NO LONGER SWALLOWS A SECOND, DIFFERENT REFUSAL ─────────
 *
 * `event_id` was `rejected:<reason>:<minute>`, so two refusals of the same
 * reason in one minute collided on the primary key and the second was silently
 * dropped. That is right for a retry storm and wrong for two different senders
 * — and it was found the moment two test payloads of different shapes produced
 * one row. The shape is in the key now, so a repeat still collapses and a
 * DIFFERENT payload does not.
 */
async function recordRejection(reason: string, detail?: string, body?: unknown) {
  try {
    const minute = new Date().toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
    const keys =
      body && typeof body === "object" && !Array.isArray(body)
        ? Object.keys(body as Record<string, unknown>).sort().slice(0, 12).join(",")
        : "";
    // Bounded and hashed into the id rather than concatenated: a long or
    // adversarial key list must not become a long primary key.
    const shape = keys ? keys.slice(0, 60) : "no-keys";
    await supabaseService()
      .from("lark_events")
      .insert({
        event_id: `rejected:${reason}:${shape}:${minute}`.slice(0, 200),
        event_type: "rejected",
        status: "rejected",
        error: `${reason}: ${detail ?? ""}${keys ? ` | keys=${keys}` : ""}`.slice(0, 500),
      });
  } catch {
    /* diagnostics must never take the endpoint down */
  }
}

export async function POST(req: NextRequest) {
  // The DM allowlist below is read before anything calls resolveIdentity, so
  // this handler warms the settings cache itself rather than relying on some
  // later call to have done it (0061).
  await refreshSettings();

  let body: LarkMessageEvent;
  try {
    body = (await req.json()) as LarkMessageEvent;
  } catch {
    await recordRejection("unparseable_body");
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  // ---- URL verification handshake (one-time, when the URL is saved) -------
  //
  // THE BOOTSTRAP DEADLOCK, AND WHY THIS BRANCH IS DELIBERATELY LENIENT
  //
  // Requiring the token here creates a deadlock that cost Rupash an evening.
  // Lark REFUSES TO SAVE the request URL until the challenge succeeds
  // ("Challenge code didn't get response" in the console), so the URL cannot
  // be configured before the token is deployed — and the token sits on the
  // very page that will not save. There is no ordering of those two steps
  // that works. The setup doc previously said "it will fail until step 5,
  // that's expected", which was simply wrong.
  //
  // So when no token is configured yet, the challenge is answered anyway.
  // This is not a hole. The handshake is Lark checking that the URL is live,
  // not an authorisation decision: the payload carries a random string and
  // the only capability granted is echoing it back. Someone pointing their
  // own Lark app at this URL would gain nothing — their events arrive
  // carrying THEIR verification token, and the check below rejects them.
  //
  // The security boundary is the event branch underneath, which fails closed:
  // no token configured means every real event is rejected. So the worst case
  // here is a bot that verifies and then answers nothing, which is visible
  // and harmless — as opposed to a setup that cannot be completed at all.
  if (body.type === "url_verification") {
    const expected = process.env.LARK_VERIFICATION_TOKEN;
    if (!expected) {
      console.warn(
        "[lark/webhook] answered URL verification in bootstrap mode — LARK_VERIFICATION_TOKEN is not set. " +
          "Real events are still rejected until it is. Set it and redeploy."
      );
      return NextResponse.json({ challenge: body.challenge });
    }
    // Once the token exists, it is checked — a challenge from a different app
    // should not quietly pass.
    if (!(await safeCompare(body.token ?? "", expected))) {
      return NextResponse.json({ error: "Invalid verification token" }, { status: 401 });
    }
    return NextResponse.json({ challenge: body.challenge });
  }

  // ---- Authenticate the event itself -------------------------------------
  // The old route only checked the token on the handshake, which left the
  // endpoint open: anyone could POST a fake event and make the bot speak.
  const token = body.header?.token ?? body.token ?? "";
  const expectedToken = process.env.LARK_VERIFICATION_TOKEN;
  if (!expectedToken || !(await safeCompare(token, expectedToken))) {
    // Distinguish the three ways this happens, because they need three
    // different fixes and all of them look like silence from the chat.
    //
    // `encrypt` is the one worth calling out: if Encrypt Key is set in the
    // Lark console, every payload arrives as {"encrypt":"<base64>"} — valid
    // JSON, so it parses, but with no type and no header token. It would
    // otherwise be indistinguishable from a forged request, and the fix
    // (turn encryption off, or implement decryption) is nothing like the fix
    // for a wrong token.
    const reason = !expectedToken
      ? "no_token_configured"
      : (body as { encrypt?: string }).encrypt
        ? "encrypted_payload"
        : token
          ? "bad_token"
          : "no_token_in_request";
    await recordRejection(reason, `event_type=${body.header?.event_type ?? body.type ?? "unknown"}`, body);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // ---- Directory changes, in real time -----------------------------------
  //
  // Lark pushes contact.user.created/updated/deleted the moment someone joins,
  // is renamed, changes email, is frozen, or leaves. Handling them here means
  // access reflects reality in seconds instead of at 01:30 tomorrow — which
  // matters most in the one direction that is not merely tidy: somebody who
  // left this morning should not still be able to ask MIRA about client
  // contracts this afternoon.
  //
  // The nightly sync is not replaced by this and should not be. Events can be
  // missed — a deploy mid-push, a retry that exhausts, a change made while the
  // subscription was off — and a directory that is only ever event-driven
  // drifts silently. Events for freshness, the nightly job for correctness;
  // the same split as Freshdesk's webhook and its backfill.
  const eventType = body.header?.event_type ?? "";
  if (eventType.startsWith("contact.user.")) {
    const openId = (body.event as { object?: { open_id?: string } } | undefined)?.object?.open_id;
    if (openId) {
      // Deliberately not awaited before responding: Lark's 3-second window
      // applies to every event type, not just messages.
      waitUntil(syncOneUser(openId, eventType));
    }
    return NextResponse.json({ ok: true });
  }

  // ---- Somebody added MIRA to a group ------------------------------------
  //
  // Rupash: "Currently, anyone can add MIRA to the group. can you restrict that
  // only the Lark User Name Rupash is able to add MIRA in the Group."
  //
  // This was the last way around the access model. Capabilities decide what a
  // person may ask; they said nothing about WHERE, so anyone could create a
  // group, drop MIRA in, and have contract values read out to whoever they had
  // invited.
  if (eventType === "im.chat.member.bot.added_v1") {
    const ev = body.event as
      | { chat_id?: string; operator_id?: { open_id?: string } }
      | undefined;
    if (ev?.chat_id) waitUntil(handleBotAddedToChat(ev.chat_id, ev.operator_id?.open_id ?? null));
    return NextResponse.json({ ok: true });
  }

  // ---- Somebody pressed 👍 or 👎 on an answer card -------------------------
  //
  // Rupash, 2026-08-30: *"Mira-lark -> can also use 👍/👎 buttons to rate"*.
  //
  // The problem this closes was measured, not assumed: **zero of 1,893 answers
  // had ever been rated.** Not for want of a mechanism — the web chat has thumb
  // buttons and `detectFeedback` below already reads "wrong"/"thanks" — but
  // because of where people are. By door: `mira-api` 1,664 (machines),
  // **`mira-lark` 206 (the humans)**, `mira-web` 23. The only surface with
  // buttons carried 23 of 1,893 turns, and in Lark the sole way to rate was
  // typing a bare word within thirty minutes that nobody had been told about.
  //
  // ── THE PERSON IS THE OPERATOR, NEVER THE PAYLOAD ─────────────────────────
  //
  // `action.value` is echoed back verbatim from the card, which makes it
  // CLIENT-SUPPLIED on the way in. It carries what to rate; it does not and
  // must not carry who rated. That comes from `event.operator.open_id`, which
  // Lark fills in. The same rule as the whole access layer: *a trusted caller
  // naming a person is asking on behalf of that person*, and the id you act on
  // is the one the platform vouched for.
  //
  // ── TWO DELIVERY SHAPES, AND THE APP IS SUBSCRIBED TO BOTH (2026-09-02) ──
  //
  // Lark's console lists card callbacks SEPARATELY from events, and MIRA 2.0
  // carries two of them: `card.action.trigger` (v2) and
  // `card.action.trigger_v1` (legacy). Lark picks; this endpoint does not get
  // to assume.
  //
  //   v2      { schema, header: { event_type }, event: { operator, action } }
  //   legacy  { open_id, token, action: { value }, open_message_id, … }
  //
  // The legacy shape has NO header and NO `event`, so `eventType` is empty and
  // this branch never ran for it — the press was authenticated, fell past every
  // handler, and was acked as an unrecognised message. **A button that records
  // nothing is worse than no button**: it takes a real opinion from a real
  // person and drops it silently, which is the exact defect 6.15.6.6 guards
  // against by not rendering buttons when there is no id to rate.
  //
  // NOTE ON DIAGNOSIS: six refusals reading `bad_token: event_type=unknown`
  // were consistent with this shape and are NOT proof of it — a token was
  // present and did not match, which this branch cannot cause. The key-shape
  // recording added to `recordRejection` is what will settle it on the next
  // press. Handling both shapes is correct regardless of what those six were.
  const legacyCard = !body.header && typeof (body as { action?: unknown }).action === "object";
  if (eventType === "card.action.trigger" || legacyCard) {
    const flat = body as unknown as {
      open_id?: string;
      action?: { value?: { kind?: string; conversation_id?: string; rating?: number } };
    };
    const ev = (body.event as
      | {
          operator?: { open_id?: string };
          action?: { value?: { kind?: string; conversation_id?: string; rating?: number } };
        }
      | undefined) ?? {
      // THE OPERATOR IS STILL TAKEN FROM THE PLATFORM, NOT THE PAYLOAD'S
      // `value`. In the legacy shape Lark puts the presser's id at the top
      // level as `open_id`; that is Lark's field, filled in by Lark, and is
      // the same guarantee `event.operator.open_id` gives in v2. What must
      // never become the source of identity is `action.value`, which is
      // echoed back verbatim from the card and is therefore client-supplied.
      operator: { open_id: flat.open_id },
      action: flat.action,
    };
    const value = ev?.action?.value;
    const rating = value?.rating === 1 ? 1 : value?.rating === -1 ? -1 : null;
    const conversationId = String(value?.conversation_id ?? "").trim();

    // An unrecognised action is acked, not guessed at. A 200 stops Lark
    // retrying something this endpoint is never going to handle.
    if (value?.kind !== "rate" || !rating || !conversationId) {
      return NextResponse.json({ ok: true, ignored: true });
    }
    return NextResponse.json(await handleCardRating(conversationId, rating, ev?.operator?.open_id ?? null));
  }

  const eventId = body.header?.event_id;
  const message = body.event?.message;
  const messageId = message?.message_id;
  const chatId = message?.chat_id;
  const senderId = body.event?.sender?.sender_id?.open_id ?? null;

  // 16.F.29. The thread this message belongs to, resolved ONCE here rather
  // than where each consumer happens to need it. Two now do — the bare-
  // feedback exception below, which had computed its own copy, and the
  // session-context lookup before the reasoner call — and two copies of "what
  // thread is this" would eventually disagree about it.
  //
  // `root_id` is the message that STARTED the thread; `parent_id` is the one
  // being replied to directly. Root first, because a thread's third question
  // must resolve to the same thread as its second, and only `root_id` is
  // stable across the whole thread. Null on an ordinary un-threaded message,
  // which is the common case and carries no context.
  const threadRootId = message?.root_id ?? message?.parent_id ?? null;

  // Anything that isn't plain text is acked and dropped — a 200 stops Lark
  // retrying something we are never going to answer.
  if (!eventId || !message || message.message_type !== "text") {
    return NextResponse.json({ ok: true, ignored: true });
  }

  let question = "";
  try {
    question = cleanQuestion(JSON.parse(message.content ?? "{}").text ?? "");
  } catch {
    return NextResponse.json({ ok: true, ignored: true });
  }
  if (!question) return NextResponse.json({ ok: true, ignored: "empty after removing mentions" });

  const supabase = supabaseService();

  // ---- IN A GROUP, MIRA ANSWERS ONLY WHEN SHE IS THE ONE ASKED -----------
  //
  // Rupash, 2026-08-17, after watching MIRA react to a message Maria addressed
  // to Poonam: "MIRA should only react and give answer once anyone in the group
  // tag MIRA and ask question."
  //
  // There was no mention check at all. Every text message in an approved group
  // was treated as a question: reacted to, sent to the reasoner, and billed.
  // Maria listing five ticket numbers for a colleague became "the question",
  // because cleanQuestion had helpfully stripped "@Poonam Gaba" out of it.
  //
  // THIS SITS BEFORE THE GROUP-APPROVAL CHECK, which matters more than it
  // looks. That check REPLIES when a group is not approved, so without the gate
  // above it, MIRA would answer every message in an unapproved group with "I'm
  // not set up to work in this group yet" — turning one unapproved group into a
  // steady stream of refusals aimed at people who never addressed her.
  //
  // Compared on open_id, never on name: a name match breaks when the app is
  // renamed and would fire for anyone the tenant happens to call MIRA.
  //
  // FAILS CLOSED. If the bot's own id cannot be read, MIRA does not answer in
  // groups. Silence is visible and costs nothing; the alternative is answering
  // messages nobody addressed to her, which is the bug being fixed. DMs are
  // unaffected — chat_type "p2p" is Rupash only and needs no tag.
  if (message.chat_type === "group") {
    const botOpenId = await getBotOpenId();
    const wasMentioned =
      !!botOpenId && (message.mentions ?? []).some((m) => m.id?.open_id === botOpenId);
    if (!wasMentioned) {
      // The whole gate rests on `mentions[].id.open_id` existing in the real
      // payload. If Lark ever nests it differently, EVERY group message stops
      // matching and MIRA goes silent in a way indistinguishable from nobody
      // asking her anything. So a message that had mentions but matched none of
      // them logs their shape — ids only, never the text — which turns that
      // failure from invisible into one line in the log.
      if ((message.mentions ?? []).length > 0) {
        console.info(
          "[lark/webhook] group message mentioned somebody else:",
          JSON.stringify((message.mentions ?? []).map((m) => ({ key: m.key, open_id: m.id?.open_id })))
        );
      }
      if (!botOpenId) {
        // Distinct from "not mentioned" on purpose: this one is a broken
        // deployment, and it must not look like ordinary quiet.
        console.error(
          "[lark/webhook] cannot read the bot's own open_id — refusing to answer in groups until it resolves"
        );
        // Collapses to one row a minute, which is what recordRejection is for:
        // a busy group must not turn one broken call into thousands of rows.
        await recordRejection("bot_identity_unavailable", "cannot verify whether MIRA was mentioned");
      }
      // ---- The exception: a message inside MIRA's own thread -------------
      //
      // WHY THIS EXISTS. The gate above has a side effect nobody looked for,
      // and it has now been found twice — the same defect, reported by two
      // different symptoms two weeks apart.
      //
      // 2026-08-18 (§2.12.11) it was FEEDBACK. A bare "wrong" mentions nobody,
      // so it was dropped here, BEFORE the event claim, leaving no row at all:
      // not answered, not rejected, no trace. 432 conversations carried zero
      // ratings and it read as apathy. It was not.
      //
      // 2026-09-02 it was the CONVERSATION. Rupash: *"when somebody tag MIRA in
      // the group then MIRA reply in thread and then when the same person reply
      // in the same thread where MIRA reply without tagging MIRA then MIRA
      // doesn't reply."* The 2026-08-18 fix was written for feedback
      // SPECIFICALLY — `detectFeedback(question)` had to return a token — so a
      // follow-up QUESTION in MIRA's own thread went exactly the way the
      // ratings had, silently and with nothing recorded to say it happened.
      //
      // **Both are one defect.** The mention gate decides "is MIRA being
      // addressed?" by looking at a single message in isolation, and inside a
      // thread she is already answering in, the THREAD is the address. Nobody
      // re-introduces themselves to continue a conversation they are in.
      //
      // Fixing the general case rather than the second symptom is the point: a
      // third shape — a correction, a "no, I meant the other one" — would
      // otherwise have arrived later as a third bug report.
      //
      // THE THREAD IS WHAT MAKES THIS SAFE, and it is why the exception is not
      // "accept anything unmentioned in an approved group". That looser version
      // catches every message a colleague types to another colleague, which is
      // Rupash's ORIGINAL report — Maria writing to Poonam — and is the bug
      // this gate exists to fix. The scope here is one thread MIRA
      // demonstrably answered.
      //
      // FOUR CONDITIONS, all required, failing closed on every one:
      //   - it is a threaded reply, so root_id or parent_id exists
      //   - somewhere in THAT thread, in THIS chat, is a question WE answered
      //   - asked by the SAME person now replying
      //   - and recently — THREAD_FOLLOW_UP_WINDOW_MINUTES, measured, see above
      //
      // SAME PERSON IS A DELIBERATE NARROWING, not an oversight. A colleague
      // joining somebody else's thread may well be addressing MIRA — and may
      // just as easily be addressing the person who asked. Rupash's report is
      // about the asker's own follow-up, that case is unambiguous, and
      // widening later is one clause where UN-widening means having already
      // answered messages nobody sent. Fail closed, the direction every other
      // gate in this file fails.
      //
      // THE QUERY IS BROADER THAN THE ONE IT REPLACES, AND THAT FIXES A SECOND
      // BUG. The feedback version matched `message_id = threadRoot` alone, so
      // its window was measured from the thread's OPENER — a thread running
      // longer than 30 minutes could not be rated on its newest answer at all.
      // Ask at 10:00, ask again at 10:35, type "wrong" at 10:36: the root sits
      // outside the window and the rating was dropped, which looks from the
      // chat exactly like a rating nobody gave. Matching the root OR any reply
      // measures from the last thing MIRA actually said, which is what both
      // callers meant all along. Same `.or()` shape and same index as the
      // thread-context lookup further down.
      //
      // Nothing new is stored and no migration is needed: 0183 already put
      // `thread_root_id` on lark_events, with the index this reads.
      // 16.F.29: resolved once at the top of the handler now, not here.
      const threadRoot = threadRootId;
      const feedbackShaped = detectFeedback(question);
      let threadIsOurs = false;
      if (threadRoot && chatId && senderId) {
        const { data: priorTurn, error: priorErr } = await supabase
          .from("lark_events")
          .select("event_id")
          .eq("chat_id", chatId)
          .eq("sender_id", senderId)
          .eq("status", "answered")
          .or(`thread_root_id.eq.${threadRoot},message_id.eq.${threadRoot}`)
          .gte("created_at", threadFollowUpWindowStart())
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        // `error` is destructured because PostgREST answers a bad column with
        // null data and no throw, and that reads exactly like "no such thread".
        // Here it would silence MIRA rather than merely lose context, so the
        // failure gets a line of its own.
        if (priorErr) {
          console.warn("[lark/webhook] thread ownership lookup failed", priorErr.message);
        } else {
          threadIsOurs = !!priorTurn;
        }
      }

      if (threadIsOurs) {
        console.info(
          "[lark/webhook] unmentioned message inside MIRA's own thread — allowed",
          JSON.stringify({ root: threadRoot, chat: chatId, feedback: feedbackShaped })
        );
        // Fall through: the access checks, the event claim, and then EITHER the
        // rating branch or the answer path, exactly as for a mentioned message.
        // This exception decides only whether the message is HEARD. Which of
        // the two it is remains detectFeedback's call, made once further down,
        // and is not re-decided here.
      } else {
        // A feedback-shaped message with no thread id at all is the case worth
        // seeing, because it is indistinguishable in the data from nobody
        // giving feedback — and if Lark ever stops sending root_id this is the
        // only thing that would say so.
        if (feedbackShaped && !threadRoot) {
          console.info(
            "[lark/webhook] feedback-shaped group message with no thread id — ignored, and this is the line to check if ratings stop arriving"
          );
        } else if (threadRoot) {
          // A threaded reply that is NOT in a thread we answered for this
          // person: somebody else's thread, or ours gone stale. Logged apart
          // from ordinary chatter because it is the exact shape a too-short
          // window would produce, and otherwise nobody would ever learn that
          // 240 minutes was the wrong number.
          console.info(
            "[lark/webhook] threaded reply outside MIRA's own thread — ignored",
            JSON.stringify({ root: threadRoot, chat: chatId })
          );
        }
        return NextResponse.json({ ok: true, ignored: "not mentioned in a group chat" });
      }
    }
  }

  // ---- Private chats are restricted to one person -------------------------
  //
  // Rupash's rule, 2026-08-15: only he may talk to MIRA one-to-one. Everyone
  // else asks in a group — where, since 2026-08-17, they must @-mention her.
  //
  // The reasoning is about witnesses rather than trust. These answers quote
  // contract values, renewal prices and client contact details; asked in a
  // group, that is visible to colleagues who would notice something being
  // pulled that has no business being pulled. A DM has no such property.
  //
  // Groups are no longer open. Membership was supposed to be the access
  // control there, which only holds if membership is itself controlled — and it
  // was not: anyone could create a group, add MIRA, and invite whoever they
  // liked. The group registry (0034) closes that; see the bot-added handler.
  //
  // FAILS OPEN WHEN UNCONFIGURED, and that is a deliberate choice rather than
  // an oversight: an empty allowlist means "no policy set", which preserves
  // today's behaviour instead of silently locking out the person trying to
  // set it up. It is inert until MIRA_DM_ALLOWED_OPEN_IDS is populated.
  //
  // WHY IT CANNOT SIMPLY BE HARDCODED: a Lark open_id is scoped PER APP. The
  // id already on file for Rupash (ou_6a08...) was issued to lark-cli's app,
  // not to MIRA, so pasting it here would match nobody and quietly deny him.
  // His id as MIRA sees it arrives with his first DM and is recorded in
  // lark_events.sender_id.
  // Threads are a group-chat construct. In a one-to-one chat the whole
  // conversation is already the thread, and asking Lark to open one there is
  // at best a no-op. Decided once here and passed down, rather than each
  // reply site re-deriving it.
  // THE THREE SEEDED CONFIG KEYS, READ AT LAST (15.2.2).
  //
  // `dm_policy`, `reply_in_thread` and `acknowledge_receipt` have sat on the
  // `mira-lark` row since 0029 and nothing has ever read them, while all three
  // behaviours were hardcoded hundreds of lines apart in this file. Same shape
  // as `client.money` gating nothing: a control that looks configured and is
  // not.
  //
  // The rule adopted with this change: a key enters config ONLY in the change
  // that adds its reader. §13, applied to configuration.
  // 15.3.2 / 16.0.5.4. This webhook IS a door, so the agent comes from the door
  // rather than from a constant repeated seven times below.
  //
  // CORRECTED 16.F.17 (2026-08-26): this used to call resolveChannel(supabase,
  // BUILT_IN_ASSISTANT_KEY, "lark") — the agent-first lookup 16.F.15.2 replaced
  // everywhere else. Left standing here deliberately, at the time, because
  // "finding the door still requires naming the agent" was true for every real
  // door THAT DAY. It stopped being true the moment mira-lark itself became a
  // routing door: `.eq("assistant_key","mira")` can no longer find its own
  // config row, so this call would have silently degraded to an EMPTY config —
  // formatting_rules and dm_policy lost in silence, the exact failure
  // channels.ts's own header describes. `resolveDoor` asks for the KIND alone,
  // so it keeps finding mira-lark's real config regardless of what routes
  // behind it — the door's own decision, not the agent's.
  const larkChannel = await resolveDoor(supabase, "lark", { defaultAgentKey: BUILT_IN_ASSISTANT_KEY });
  const larkAgentKey = larkChannel.ok ? larkChannel.door.agentKey : BUILT_IN_ASSISTANT_KEY;
  const chConfig = larkChannelConfig(larkChannel.ok ? larkChannel.door.config : {});

  // Threads are a group construct. In a one-to-one chat the whole conversation
  // IS the thread and asking Lark to open one is at best a no-op — so config
  // can turn threading off, and cannot turn it on where it means nothing.
  const inThread = chConfig.replyInThread && message.chat_type === "group";

  // WHO MAY DM.
  //
  // `super_admin_only` resolves open_ids from `employees` rather than reading a
  // hand-maintained list. Measured before switching: the env var holds exactly
  // the one id the lookup returns, so this changes nothing today — and it
  // removes a value somebody has to keep in step by hand. Lark open_ids are
  // scoped PER APP, and that list has already gone stale once, when the tenant
  // moved to MIRA 2.0.
  //
  // The env var stays as the fallback for one release (15.2.2), which is what
  // `allowlist` selects — and what an absent config defaults to.
  const dmAllowlist =
    chConfig.dmPolicy === "super_admin_only"
      ? await superAdminOpenIds(supabase)
      : chConfig.dmPolicy === "open"
        ? []
        : settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean);

  // An EMPTY list means "no policy set" and preserves today's behaviour, which
  // is why `open` produces one — the same reasoning the original comment gave
  // for not locking out the person setting it up. `super_admin_only` returning
  // empty is different and deliberate: `superAdminOpenIds` fails CLOSED, so a
  // lookup failure refuses every DM rather than opening them to the tenant.
  const dmRestricted =
    chConfig.dmPolicy === "super_admin_only" || dmAllowlist.length > 0;

  if (message.chat_type === "p2p" && dmRestricted) {
    if (!senderId || !dmAllowlist.includes(senderId)) {
      // CLAIM FIRST, THEN REPLY — the same insert-is-the-lock rule the answering
      // path uses further down, which this branch used to skip.
      //
      // It replied and THEN recorded, so a redelivered event reached the reply
      // before any row existed to collide with. Both deliveries answered; only
      // the first insert survived. Observed on 2026-08-20 as two identical
      // refusals to one DM, with a single `lark_events` row to show for it —
      // which is also why it never looked like a duplication bug from the data.
      //
      // Recorded either way: who tried to ask privately is worth knowing.
      const { error: refusalClaim } = await supabase.from("lark_events").insert({
        event_id: eventId,
        event_type: body.header?.event_type ?? null,
        chat_id: chatId ?? null,
        message_id: messageId ?? null,
        sender_id: senderId,
        question,
        status: "rejected",
        error: `direct message from ${senderId ?? "unknown sender"} — not on the DM allowlist`,
      });
      if (refusalClaim?.code === "23505") {
        return NextResponse.json({ ok: true, duplicate: true });
      }
      if (refusalClaim) {
        console.error("[lark/webhook] could not record DM refusal", refusalClaim);
      }
      // Say why. Silence would read as the bot being broken, which is exactly
      // the failure mode that cost this project a day.
      if (messageId) {
        await replyToMessage(
          messageId,
          "I only answer direct messages from Rupash. Ask me in a team group instead — " +
            "add me to the chat and @-mention me, and I'll answer there.",
          inThread
        ).catch((err) => console.error("[lark/webhook] could not send DM refusal", err));
      }
      return NextResponse.json({ ok: true, refused: "dm_not_allowed" });
    }
  }

  // ---- Is MIRA allowed to work in this group? ----------------------------
  //
  // The other half of the group control. Refusing the ADD is not enough on its
  // own: MIRA can be added while this endpoint is down, or added before the
  // event was ever subscribed — the "Maintenance Team" group predates all of
  // this — so the answering path has to check too, rather than trusting that
  // the join path caught everything.
  //
  // Reads `status = 'approved'` rather than "not blocked", so a group nobody
  // has a row for is refused. Absence means undecided, and undecided must not
  // read as yes.
  // Set when the group branch clears its approval check, and read AFTER the
  // event claim wins (15.0.2). It cannot simply be `chatId`: a chat id is
  // present for unapproved groups and for DMs too.
  let approvedGroupChatId: string | null = null;

  if (message.chat_type === "group" && chatId) {
    const { data: chat, error: chatError } = await supabase
      .from("assistant_chats")
      .select("status")
      .eq("assistant_key", larkAgentKey)
      .eq("chat_id", chatId)
      .maybeSingle();

    // Fail closed on a lookup error too. If the access check itself is broken,
    // the safe reading is "no", not "carry on".
    if (chatError || chat?.status !== "approved") {
      // Claim before replying, same as the DM branch above and the answering
      // path below. This one is worse if it doubles: an unapproved group is
      // usually a group full of people, and a redelivered message would tell
      // all of them twice that the bot is not set up.
      const { error: refusalClaim } = await supabase.from("lark_events").insert({
        event_id: eventId,
        event_type: body.header?.event_type ?? null,
        chat_id: chatId,
        message_id: messageId ?? null,
        sender_id: senderId,
        question,
        status: "rejected",
        error: chatError
          ? `group check failed: ${chatError.message}`.slice(0, 500)
          : `group ${chatId} is not approved for mira`,
      });
      if (refusalClaim?.code === "23505") {
        return NextResponse.json({ ok: true, duplicate: true });
      }
      if (refusalClaim) {
        console.error("[lark/webhook] could not record group refusal", refusalClaim);
      }
      if (messageId) {
        await replyToMessage(
          messageId,
          // 15.0.8: shared, so the group refusal cannot drift away from the
          // person refusals it sits beside.
          placeRefusalMessage("group_not_approved"),
          inThread
        ).catch((err) => console.error("[lark/webhook] could not send group refusal", err));
      }
      return NextResponse.json({ ok: true, refused: "chat_not_approved" });
    }

    // Approved. The usage counter used to fire HERE, above the event claim, so
    // a Lark redelivery counted again while only one delivery was ever
    // answered — the console's "which groups actually use MIRA" inflated by the
    // transport. Recorded now, counted after the claim wins (15.0.2).
    approvedGroupChatId = chatId;
  }

  // ---- Claim the event ---------------------------------------------------
  // The insert IS the lock. A duplicate delivery hits the primary key and is
  // rejected atomically, however close together the two arrive.
  const { error: claimError } = await supabase.from("lark_events").insert({
    event_id: eventId,
    event_type: body.header?.event_type ?? null,
    chat_id: chatId ?? null,
    message_id: messageId ?? null,
    sender_id: senderId,
    question,
    status: "processing",
    // 16.F.29. Recorded at CLAIM time, not after the answer, so a question
    // that dies mid-loop still leaves its thread position behind — the row
    // most worth having, for the same reason `tool_calls` carries no FK.
    thread_root_id: threadRootId,
  });

  if (claimError) {
    // 23505 = unique_violation: a retry of something already in flight or
    // done. Ack so Lark stops, and answer nothing.
    if (claimError.code === "23505") {
      return NextResponse.json({ ok: true, duplicate: true });
    }
    console.error("[lark/webhook] could not claim event", claimError);
    return NextResponse.json({ ok: true, error: "claim failed" });
  }

  // ---- Usage, now that this delivery is the one being answered -----------
  //
  // Below the claim on purpose (15.0.2). Everything above returned early: a
  // duplicate at the 23505 branch, an unapproved group in its own branch with
  // its own claim. Reaching this line means exactly one delivery of this event
  // got here, and it is about to produce an answer.
  //
  // Still fire-and-forget — a usage stamp is not worth delaying a reply for,
  // and a failure is logged rather than surfaced.
  if (approvedGroupChatId) {
    void supabase
      .rpc("touch_assistant_chat", { p_assistant_key: larkAgentKey, p_chat_id: approvedGroupChatId })
      .then(({ error }) => {
        if (error) console.error("[lark/webhook] touch_assistant_chat failed", error);
      });
  }

  // ---- Is this a rating rather than a question? --------------------------
  //
  // "wrong" or "thanks" on its own, within half an hour of MIRA's last answer
  // to this person, is feedback on that answer — the only signal the system has
  // about whether real answers to real questions are any good. The eval suite
  // measures nine fixed questions against a fixture; it says nothing about the
  // ones that matter.
  //
  // ONLY when the whole message is a feedback token. "the hosting record is
  // wrong" is a question, and reading it as a downvote would swallow a real
  // request in silence — much worse than missing a rating. See
  // lib/brain/feedback.ts.
  //
  // Detected here (a pure string test, free) but ACTED ON inside waitUntil
  // below, never before the response. Lark retries anything it does not get a
  // 200 for within 3 seconds, and recording a rating means two database reads
  // and a Lark API call — comfortably enough to blow that window and turn one
  // rating into a duplicate delivery. Same reason the answer itself is deferred.
  //
  // Placed AFTER the access checks and the event claim, so a rating obeys the
  // same DM and group rules as a question and a Lark retry cannot double-count
  // it.
  const rating = detectFeedback(question);

  // ---- Answer after responding ------------------------------------------
  const origin = new URL(req.url).origin;
  const serviceToken = process.env.BRAIN_SERVICE_TOKEN;

  waitUntil(
    (async () => {
      // ---- A rating short-circuits the whole answer path -------------------
      if (rating) {
        const { data: rater } = senderId
          ? await supabase.from("employees").select("id").eq("lark_open_id", senderId).maybeSingle()
          : { data: null };
        const target = await findRateableConversation(supabase, rater?.id ?? null, "lark");

        if (target) {
          await recordFeedback(supabase, {
            conversationId: target.id,
            employeeId: rater?.id ?? null,
            rating,
          });
          // Always says something. If the detector has misread a real question,
          // this is the only way the person finds out — silence would look like
          // MIRA ignoring them.
          if (messageId) {
            await replyToMessage(messageId, feedbackAcknowledgement(rating), inThread).catch((err) =>
              console.error("[lark/webhook] could not acknowledge feedback", err)
            );
          }
          await supabase
            .from("lark_events")
            .update({ status: "answered", answered_at: new Date().toISOString() })
            .eq("event_id", eventId);
          return;
        }
        // Nothing recent to attach it to — fall through and answer it as a
        // question. "thanks" with no preceding answer is a greeting, and MIRA
        // replying to it beats MIRA ignoring it.
      }

      // ---- Tell them it landed, before doing the slow part ----------------
      //
      // Rupash's ask, and he is right: a question takes 20-40 seconds to
      // answer, and until now those 40 seconds were indistinguishable from a
      // bot that is broken or was never listening. Someone waiting on silence
      // asks again, or gives up and stops using it.
      //
      // THIS WAS AN EMOJI REACTION UNTIL 2026-08-17, and Rupash replaced it
      // with this exact wording after seeing it in a real chat. The reasoning
      // for the reaction was that it is quieter — it attaches to the message
      // instead of adding a line — but Lark reactions come from a fixed
      // vocabulary, so "OnIt" rendered as an emoji that says nothing about who
      // reacted or why. In a busy group, an unexplained emoji is not a quieter
      // acknowledgement; it is an ambiguous one. A named line is unmistakable.
      //
      // Best-effort. Failing to say "on it" must never stop the actual answer —
      // that would trade a cosmetic problem for a real one.
      // 15.2.2: `acknowledge_receipt`, read rather than assumed. Defaults to
      // ON, which is what it has always done — the whole point of the line is
      // removing ambiguity during the 20-40 second wait, and a channel that
      // wants silence should have to say so.
      //
      // ---- 16.A.15 — THE ACKNOWLEDGEMENT IS A CARD, AND IT SAYS THE SAME
      //      WORDS ------------------------------------------------------------
      //
      // A card can be revised after it is sent; a text message cannot. So the
      // acknowledgement becomes the surface the answer is written INTO, rather
      // than a line that is superseded by a second message forty seconds later.
      //
      // What does NOT change is the wording. `acknowledgementLine()` is the one
      // implementation of Rupash's sentence, imported by both branches below,
      // so the card and the text acknowledgement cannot drift — and second zero
      // in a Lark chat is byte-identical to what it was yesterday.
      //
      // FALLS BACK COMPLETELY. `sendInteractiveCardReply` returns null rather
      // than throwing, so a missing scope, a refused card or an unthreadable
      // reply all land on the text acknowledgement and the blocking answer path
      // underneath — which is the flow this file shipped for a year.
      let cardMessageId: string | null = null;
      if (messageId && chConfig.acknowledgeReceipt && chConfig.streamToCard) {
        cardMessageId = await sendInteractiveCardReply(
          messageId,
          progressCard({ text: "", status: null }, ASSISTANT_NAME),
          inThread
        );
      }
      if (messageId && chConfig.acknowledgeReceipt && !cardMessageId) {
        try {
          await replyToMessage(messageId, acknowledgementLine(ASSISTANT_NAME), inThread);
        } catch (ackErr) {
          console.error("[lark/webhook] could not acknowledge receipt", ackErr);
        }
      }

      let answer = "";
      try {
        // ── 16.F.29 — THE THREAD'S OWN PREVIOUS TURN ──────────────────────
        //
        // Rupash: *"when we asked the question from MIRA and MIRA replied and
        // then when we again reply in the same thread than MIRA lost the
        // context."*
        //
        // `/api/brain/ask` has accepted `previousConversationId` since
        // 16.E.17 and this door has never sent it, so every Lark follow-up
        // fell back to the IMPLICIT lookup — same person, same channel,
        // within 15 minutes. A thread replied to an hour later got nothing,
        // which from the chat is indistinguishable from having forgotten.
        //
        // THE NEWEST TURN IN THE THREAD, NOT THE OLDEST. A thread's third
        // question must continue the second answer, so the row is found by
        // `thread_root_id` (every reply) OR `message_id` (the opener, whose
        // own thread_root is null) and ordered by recency. Getting this
        // backwards would be worse than no fix: it would answer follow-ups
        // against a subject two turns stale, confidently.
        //
        // FAILS OPEN TO TODAY'S BEHAVIOUR. No thread, no match, or a query
        // error all leave this null and the question is answered exactly as
        // it is now. `error` is destructured because PostgREST returns null
        // data on a bad column and that reads as "no previous turn".
        let previousConversationId: string | null = null;
        if (threadRootId && chatId) {
          const { data: priorTurn, error: priorErr } = await supabase
            .from("lark_events")
            .select("conversation_id")
            .eq("chat_id", chatId)
            .or(`thread_root_id.eq.${threadRootId},message_id.eq.${threadRootId}`)
            .not("conversation_id", "is", null)
            .neq("event_id", eventId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (priorErr) {
            console.warn("[lark/webhook] thread context lookup failed", priorErr.message);
          } else if (priorTurn?.conversation_id) {
            previousConversationId = priorTurn.conversation_id as string;
          }
        }

        // ── 16.F.39 — THE CORRECTION THAT FOLLOWS A 👎 BECOMES A PROPOSAL ──
        //
        // Rupash, 2026-08-31: *"build learning loop so that it can self learn
        // and improve."*
        //
        // Everything needed already existed and nothing connected it.
        // `teaching_corrections` and five destination handlers shipped in
        // 16.E.9 and the table held **zero rows** — built, tested, and never
        // called from the one place corrections actually get typed. The same
        // shape as session memory before 16.F.29: a working feature with no
        // caller.
        //
        // ── IT IS ANSWERED FIRST AND CAPTURED SECOND, NEVER INSTEAD ────────
        //
        // The obvious design — treat the message after a downvote as feedback
        // rather than a question — would have swallowed the exact message
        // that prompted this: *"it is not showing the Terumo 13 websites"* is
        // a correction AND a question, and the person wants the answer. So
        // this changes nothing about answering. It runs beside it, and a
        // failure here costs a proposal and never a reply.
        //
        // ── PROPOSED, NOT LEARNED ─────────────────────────────────────────
        //
        // `proposeCorrection` deliberately does NOT apply. `persistent_memory`
        // is injected into future answers, so a wrong entry does not sit
        // inertly in a table — it argues with the records in every later
        // answer. A human picks the destination and applies it.
        //
        // THE TRIGGER IS A REAL DOWNVOTE ON THIS THREAD, which is what makes
        // it specific rather than a guess about tone: the person pressed 👎 on
        // an answer, and this is what they said next about it.
        if (previousConversationId && senderId) {
          waitUntil(
            (async () => {
              try {
                const { data: prior, error: priorErr } = await supabase
                  .from("ai_conversations")
                  .select("id, rating, rated_at, question")
                  .eq("id", previousConversationId)
                  .maybeSingle();
                if (priorErr || !prior || prior.rating !== -1 || !prior.rated_at) return;

                // Bounded by the same window a rating is collected in, so a
                // downvote from yesterday cannot claim an unrelated message.
                if (prior.rated_at < feedbackWindowStart()) return;

                const { data: emp } = await supabase
                  .from("employees")
                  .select("id")
                  .eq("lark_open_id", senderId)
                  .maybeSingle();

                const { proposeCorrection } = await import("@/lib/brain/teaching");
                const made = await proposeCorrection(supabase, {
                  // The PROPOSED destination, not a decision — `memory` is
                  // where a per-client fact belongs and is what a reviewer
                  // will most often confirm, but nothing runs until they do.
                  destination: "memory",
                  correctionText: question,
                  conversationId: previousConversationId,
                  correctedByEmployeeId: emp?.id ?? null,
                  correctedByHint: emp?.id ? null : senderId,
                  channelKey: "mira-lark",
                });
                if (made) {
                  console.info(
                    "[lark/webhook] correction proposed after a downvote",
                    JSON.stringify({ correction: made.id, on: previousConversationId, status: made.status })
                  );
                }
              } catch (err) {
                console.warn("[lark/webhook] could not propose a correction", String(err));
              }
            })()
          );
        }

        // ---- The streamed branch, when a card is standing by ---------------
        //
        // Everything below this block is the unchanged blocking path, and it
        // stays as the fallback rather than being deleted. Two reasons, and the
        // second is the load-bearing one: a channel can turn `stream_to_card`
        // off with no deploy, and a card that could not be sent must still be
        // answerable.
        if (cardMessageId) {
          const outcome = await streamAnswerOntoCard({
            origin,
            serviceToken,
            question,
            senderId,
            cardMessageId,
            assistantName: ASSISTANT_NAME,
            // 16.F.29. THE LIVE PATH. `stream_to_card` defaults to ON, so this
            // branch — not the blocking one below — is what answers real Lark
            // questions. Omitting it here is precisely how the first version of
            // the thread fix came to be wired into the branch that does not run.
            previousConversationId,
          });

          // The one line that says whether the throttle is doing its job in
          // production. `patches` against `deltas` is the whole claim of
          // 16.A.15, and an answer that quietly starts patching 400 times would
          // otherwise look exactly like an answer that patches 30 times.
          console.info(
            "[lark/webhook] card stream",
            JSON.stringify({ event: eventId, kind: outcome.kind, ...outcome.stats })
          );

          if (outcome.kind === "failed") {
            // Rejoins the existing catch, so a streamed failure and a blocking
            // failure produce the same apology and the same `lark_events` row.
            throw new Error(outcome.detail);
          }

          const text = outcome.kind === "answered" ? outcome.answer : outcome.message;
          // `deliveredOnCard` is the ONLY thing this branch has to know. False
          // means the card did not take the final patch, so the answer is
          // posted the way it always was and the card is left on its last
          // progress state — which is exactly the two-message flow that
          // preceded this item, not a lost answer.
          if (!outcome.deliveredOnCard) {
            if (messageId) await replyToMessage(messageId, text, inThread);
            else if (chatId) await sendMessage(chatId, text);
          }

          await supabase
            .from("lark_events")
            .update(
              outcome.kind === "answered"
                ? {
                    status: "answered",
                    answered_at: new Date().toISOString(),
                    // 16.F.29. Without this the thread lookup above can never
                    // match anything on the path that actually runs.
                    conversation_id: outcome.conversationId ?? null,
                  }
                : {
                    status: "refused",
                    answered_at: new Date().toISOString(),
                    error: `${outcome.reason}: ${outcome.message}`.slice(0, 500),
                  }
            )
            .eq("event_id", eventId);
          return;
        }

        const askRes = await fetch(`${origin}/api/brain/ask`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // /api/brain/ask sits behind auth, so the call needs the machine
            // token. Without it this silently answered a redirect page.
            ...(serviceToken ? { "x-brain-service-token": serviceToken } : {}),
          },
          body: JSON.stringify({
            question,
            channel: "lark",
            employeeExternalId: senderId,
            // Omitted when absent rather than sent as null — an explicit null
            // and an absent key mean the same thing to the reader, and one of
            // them is what every other caller already sends.
            ...(previousConversationId ? { previousConversationId } : {}),
          }),
        });

        const payload = (await askRes.json()) as {
          answer?: string;
          error?: string;
          reason?: string;
          // 16.F.29. Already returned by /api/brain/ask, and returned from
          // the row that was actually WRITTEN rather than the id it minted —
          // so a turn whose insert failed reports null here and no follow-up
          // is ever pointed at a conversation that does not exist.
          conversationId?: string | null;
        };

        // 16.B.1.6 — A REFUSAL IS AN ANSWER, AND THIS DOOR USED TO THROW IT AWAY.
        //
        // Every refusal sentence in this system is written once, in
        // lib/brain/refusals.ts and lib/brain/channels.ts, because 15.0.8 spent
        // a day making the web page and the API say the same words. This line
        // then threw on `payload.error` — so "you are not on the Verz staff
        // list, ask Rupash to add you", "your access is suspended", "your role
        // does not reach this assistant" and the spend cap ALL arrived in Lark
        // as one generic apology, with the real sentence buried in
        // `lark_events.error` where nobody reads it.
        //
        // Lark is where 60 of the human questions come from, and it is the one
        // door where the person cannot open a console to find out why.
        //
        // A refusal carries `reason`; a genuine failure does not. That is the
        // discriminator, and it is the same field the web chat already reads.
        // Anything without one still throws, because "the model timed out" is
        // not something to hand somebody as though it were a decision about
        // them.
        if (payload.reason && payload.error) {
          if (messageId) await replyToMessage(messageId, payload.error, inThread);
          else if (chatId) await sendMessage(chatId, payload.error);
          await supabase
            .from("lark_events")
            .update({
              status: "refused",
              answered_at: new Date().toISOString(),
              error: `${payload.reason}: ${payload.error}`.slice(0, 500),
            })
            .eq("event_id", eventId);
          return;
        }

        if (!askRes.ok || payload.error) {
          throw new Error(payload.error ?? `HTTP ${askRes.status}`);
        }
        answer = payload.answer ?? "";
        if (!answer) throw new Error("empty answer");

        // Reply in-thread. After 20–40 seconds the chat has usually moved on,
        // and an un-threaded reply reads as a non-sequitur.
        // In-thread, so a long answer sits under the question in a group
        // rather than pushing the conversation off the screen.
        if (messageId) await replyToMessage(messageId, answer, inThread);
        else if (chatId) await sendMessage(chatId, answer);

        await supabase
          .from("lark_events")
          .update({
            status: "answered",
            answered_at: new Date().toISOString(),
            // 16.F.29. THE OTHER HALF OF THE THREAD FIX. Without this the
            // lookup above can never match anything, and the whole change is
            // a query that always returns nothing — which passes every test
            // that only checks it does not crash.
            conversation_id: payload.conversationId ?? null,
          })
          .eq("event_id", eventId);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error("[lark/webhook] failed to answer", detail);

        // Say something rather than leave the person waiting on silence.
        // Best-effort: if Lark itself is the thing that's broken, this fails
        // too, and the row still records why.
        try {
          const sorry =
            `Sorry — ${ASSISTANT_NAME} couldn't answer that just now. The error has been logged; ` +
            "please try again, or ask a colleague to check the Brain's logs.";
          // 16.A.15: a card left reading "is on it..." forever is the exact
          // failure this item exists to remove — silence wearing a working
          // bot's clothes. So the apology goes ONTO the card when there is one,
          // and only becomes a second message if that patch is refused too.
          const patched = cardMessageId
            ? await patchInteractiveCard(cardMessageId, answerCard(sorry))
            : false;
          if (patched) {
            /* the card now says it, and a second message would say it twice */
          } else if (messageId) await replyToMessage(messageId, sorry, inThread);
          else if (chatId) await sendMessage(chatId, sorry);
        } catch (replyErr) {
          console.error("[lark/webhook] could not send failure notice", replyErr);
        }

        await supabase
          .from("lark_events")
          .update({ status: "failed", error: detail.slice(0, 500) })
          .eq("event_id", eventId);
      }
    })()
  );

  // Back to Lark well inside its 3-second window.
  return NextResponse.json({ ok: true });
}

/**
 * Decide whether MIRA stays in a group somebody just added it to.
 *
 * THREE OUTCOMES, IN THIS ORDER, AND THE ORDER IS THE DESIGN:
 *
 *   1. The chat is already approved -> stay, whoever did the adding.
 *   2. The operator holds `admin`    -> approve it and stay.
 *   3. Anything else                 -> record who tried, say why, leave.
 *
 * Case 1 has to come first or the console's Approve button is a lie. Approving
 * a group MIRA has already left only helps if re-adding then works, and it only
 * works if an existing approval outranks who is doing the re-adding — otherwise
 * Rupash approves a group, a team lead adds MIRA back, and MIRA leaves again.
 *
 * Case 2 is `admin`, not a new capability. Rupash asked for seven capabilities
 * "few enough to hold in your head", and where an assistant may work is an
 * administrative decision, not a new kind of thing. Nobody has to learn a
 * capability that exists for one event.
 *
 * Case 3 announces before leaving. A bot that silently vanishes looks broken
 * and generates a support question; one that says why generates a request to
 * Rupash, which is the outcome the policy actually wants.
 */
/**
 * Record a 👍/👎 pressed on an answer card, and answer Lark in the shape it
 * expects for a card action: a `toast` the presser sees, and a replacement
 * `card` everyone in the chat sees.
 *
 * ── IT REPLIES IN THE SAME REQUEST, NOT VIA `waitUntil` ─────────────────────
 *
 * Every other handler here acks fast and works afterwards, because answering a
 * question takes 20–40 seconds and Lark retries after three. **This is the one
 * that must not do that.** A card action's response IS the toast and the card
 * update; deferring the work means returning an empty 200, which Lark renders
 * as a button that did nothing. The work is two indexed queries and an update —
 * comfortably inside the window that made deferral necessary elsewhere.
 *
 * ── FAILING VISIBLY, BECAUSE THE POINT IS TO EARN TRUST IN THE BUTTON ───────
 *
 * `recordFeedback` returns whether it wrote. If it did not, the toast says so
 * rather than thanking somebody for an opinion that was dropped — this channel
 * is being built from a standing start of zero ratings, and one silent failure
 * teaches a person the button is decorative.
 */
async function handleCardRating(
  conversationId: string,
  rating: 1 | -1,
  operatorOpenId: string | null
): Promise<Record<string, unknown>> {
  const supabase = supabaseService();

  // Who pressed it, resolved from the id LARK vouched for. A rating from
  // somebody the directory does not know still records — the group is already
  // access-controlled, and an unattributed opinion on an answer everyone in the
  // room can see is worth more than a discarded one — it simply carries a null
  // `rated_by`, which is honest rather than invented.
  let employeeId: string | null = null;
  let ratedBy = "someone";
  if (operatorOpenId) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name")
      .eq("lark_open_id", operatorOpenId)
      .maybeSingle();
    employeeId = data?.id ?? null;
    if (data?.full_name) ratedBy = data.full_name;
  }

  const { data: conversation, error } = await supabase
    .from("ai_conversations")
    .select("id, answer")
    .eq("id", conversationId)
    .maybeSingle();
  if (error || !conversation) {
    return {
      toast: {
        type: "error",
        content: "That answer is no longer on file, so the rating was not recorded.",
      },
    };
  }

  const wrote = await recordFeedback(supabase, { conversationId, employeeId, rating });
  if (!wrote) {
    return { toast: { type: "error", content: "Sorry — that did not save. Nothing was recorded." } };
  }

  return {
    toast: {
      type: "success",
      // 16.F.53. The downvote toast asks too, because the toast is what the
      // person who pressed actually looks at — the card note is seen by the
      // whole group but is not addressed to anybody in particular.
      content:
        rating === 1
          ? "Thanks — marked helpful."
          : "Thanks. If you know what it should have said, reply in this thread and it goes for review.",
    },
    // `type: "raw"` replaces the card wholesale, which is what removes the
    // buttons. Rebuilt from the STORED answer rather than from anything the
    // client sent back, so a tampered `value` cannot rewrite what MIRA said.
    card: { type: "raw", data: ratedCard(String(conversation.answer ?? ""), rating, ratedBy) },
  };
}

async function handleBotAddedToChat(chatId: string, operatorOpenId: string | null): Promise<void> {
  const supabase = supabaseService();

  // 15.3.2. This handler resolves the door ITSELF rather than taking the agent
  // as a parameter, because it runs on a different path: the bot-added event is
  // handled early, before the message path resolves the channel, so there is
  // nothing in scope to pass. One extra round trip is the right trade here —
  // 16.B.16 measured a production round trip at 301ms and this fires when
  // somebody adds the bot to a chat, not on every question.
  //
  // Falls back to the built-in key rather than refusing: this function EXISTS to
  // eject the bot from an unauthorised chat, and failing closed on a read blip
  // would mean staying in a chat it was never allowed to join.
  //
  // resolveDoor, not resolveChannel, since 16.F.17 (2026-08-26) — see the
  // message handler's own note above. The fallback value here happened to stay
  // numerically correct even under the old, now-broken lookup (both resolve to
  // BUILT_IN_ASSISTANT_KEY for mira-lark), which is exactly the kind of
  // coincidence worth not depending on.
  const door = await resolveDoor(supabase, "lark", { defaultAgentKey: BUILT_IN_ASSISTANT_KEY });
  const larkAgentKey = door.ok ? door.door.agentKey : BUILT_IN_ASSISTANT_KEY;

  try {
    const { data: existing } = await supabase
      .from("assistant_chats")
      .select("status")
      .eq("assistant_key", larkAgentKey)
      .eq("chat_id", chatId)
      .maybeSingle();

    const name = await getChatName(chatId);

    if (existing?.status === "approved") {
      await supabase
        .from("assistant_chats")
        .update({ name, added_by_open_id: operatorOpenId })
        .eq("assistant_key", larkAgentKey)
        .eq("chat_id", chatId);
      await sendMessage(
        chatId,
        `Hello — I'm **${ASSISTANT_NAME}**. @-mention me with a client name and I'll pull up their maintenance, ` +
          "renewals and recent tickets."
      ).catch((err) => console.error("[lark/webhook] could not greet", err));
      return;
    }

    const identity = operatorOpenId
      ? await resolveIdentity(supabase, { larkOpenId: operatorOpenId, channelKey: "mira-lark" })
      : null;
    const authorised = identity ? can(identity, "admin") : false;

    await supabase.from("assistant_chats").upsert(
      {
        assistant_key: larkAgentKey,
        chat_id: chatId,
        name,
        status: authorised ? "approved" : "blocked",
        added_by_open_id: operatorOpenId,
        added_by_employee_id: identity?.employee?.id ?? null,
        added_at: new Date().toISOString(),
        decided_by: authorised ? (identity?.employee?.id ?? null) : null,
        decided_at: authorised ? new Date().toISOString() : null,
        note: authorised
          ? null
          : `Added by ${identity?.employee?.full_name ?? operatorOpenId ?? "an unknown user"}, who does not hold the admin capability. MIRA left the chat.`,
      },
      { onConflict: "assistant_key,chat_id" }
    );

    if (authorised) {
      await sendMessage(
        chatId,
        `Hello — I'm **${ASSISTANT_NAME}**. @-mention me with a client name and I'll pull up their maintenance, ` +
          "renewals and recent tickets."
      ).catch((err) => console.error("[lark/webhook] could not greet", err));
      return;
    }

    // Say it, then go. Best-effort on the message — leaving is the part that
    // enforces the policy, and it must happen even if the notice cannot be sent.
    await sendMessage(
      chatId,
      "Thanks for adding me — but I need an administrator to approve a group before I can work in it, " +
        "so I'll step out for now. Ask Rupash to approve this chat and add me back."
    ).catch((err) => console.error("[lark/webhook] could not send refusal", err));

    const left = await leaveChat(chatId);
    if (!left) {
      // Recorded rather than retried. MIRA is still `blocked`, so the message
      // path refuses every question here regardless — the policy holds even
      // when the exit does not.
      await supabase
        .from("assistant_chats")
        .update({ note: "Refused, but could not leave the chat — still blocked, so no question here is answered. Remove MIRA manually." })
        .eq("assistant_key", larkAgentKey)
        .eq("chat_id", chatId);
    }
  } catch (err) {
    console.error(`[lark/webhook] bot-added handling failed for ${chatId}`, err);
  }
}

/**
 * Bring one person's record into line with Lark, from a contact event.
 *
 * Re-reads the user rather than trusting the event payload — see getLarkUser()
 * for why. If Lark no longer returns them, they are deactivated rather than
 * deleted, for the same reason the nightly sync does: six foreign keys point
 * at employees, including every logged conversation, and "who asked this?"
 * must keep having an answer for people who have left.
 *
 * ROLE AND ADJUSTMENTS ARE NEVER TOUCHED. Those are human decisions made in the
 * console, and an event quietly reverting them would make the console
 * untrustworthy — which is worse than the console not existing.
 */
async function syncOneUser(openId: string, eventType: string): Promise<void> {
  const supabase = supabaseService();

  try {
    const user = await getLarkUser(openId);

    if (!user) {
      // Gone from Lark, or outside the app's data range. Either way there is
      // no longer a person here to grant access to.
      const { error } = await supabase
        .from("employees")
        .update({ active: false })
        .eq("lark_open_id", openId)
        .eq("is_super_admin", false); // never the administrator, ever
      if (error) console.error("[lark/webhook] deactivate failed", error);
      else console.log(`[lark/webhook] ${eventType}: deactivated ${openId}`);
      return;
    }

    const email = (user.email || user.enterprise_email || null)?.toLowerCase() ?? null;
    const name = user.name || user.en_name || email || openId;
    const active = isActiveInLark(user);

    const { data: existing } = await supabase
      .from("employees")
      .select("id, is_super_admin")
      .eq("lark_open_id", openId)
      .maybeSingle();

    if (existing) {
      const patch: Record<string, unknown> = { full_name: name };
      if (email) patch.email = email;
      // A super admin is never deactivated by an automated path. The failure
      // mode of an access system is locking out the person who administers it.
      if (!existing.is_super_admin) patch.active = active;

      const { error } = await supabase.from("employees").update(patch).eq("id", existing.id);
      if (error) console.error("[lark/webhook] update failed", error);
      else console.log(`[lark/webhook] ${eventType}: updated ${name}`);
      return;
    }

    // New joiner. The default role is data, not a constant — whoever changed
    // it in the console meant it to apply here too.
    const { data: defaultRole } = await supabase
      .from("roles")
      .select("key")
      .eq("is_default", true)
      .maybeSingle();

    const { error } = await supabase.from("employees").insert({
      full_name: name,
      email,
      lark_open_id: openId,
      role_key: defaultRole?.key ?? null,
      active,
    });
    if (error) console.error("[lark/webhook] insert failed", error);
    else console.log(`[lark/webhook] ${eventType}: added ${name} as ${defaultRole?.key}`);
  } catch (err) {
    // Never throw out of a webhook. Lark already has its 200, and the nightly
    // sync is the backstop that will pick this person up regardless.
    console.error(`[lark/webhook] contact sync failed for ${openId}`, err);
  }
}
