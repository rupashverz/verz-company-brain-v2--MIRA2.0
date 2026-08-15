import { NextRequest, NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { supabaseService } from "@/lib/supabase";
import {
  reactToMessage,
  replyToMessage,
  sendMessage,
  getLarkUser,
  isActiveInLark,
} from "@/lib/integrations/lark";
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
      mentions?: Array<{ key?: string; name?: string }>;
    };
    sender?: { sender_id?: { open_id?: string; union_id?: string; user_id?: string } };
  };
  // v1 (legacy) shape
  type?: string;
  challenge?: string;
  token?: string;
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
async function recordRejection(reason: string, detail?: string) {
  try {
    const minute = new Date().toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
    await supabaseService()
      .from("lark_events")
      .insert({
        event_id: `rejected:${reason}:${minute}`,
        event_type: "rejected",
        status: "rejected",
        error: detail ? `${reason}: ${detail}`.slice(0, 500) : reason,
      });
  } catch {
    /* diagnostics must never take the endpoint down */
  }
}

export async function POST(req: NextRequest) {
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
    await recordRejection(reason, `event_type=${body.header?.event_type ?? body.type ?? "unknown"}`);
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

  const eventId = body.header?.event_id;
  const message = body.event?.message;
  const messageId = message?.message_id;
  const chatId = message?.chat_id;
  const senderId = body.event?.sender?.sender_id?.open_id ?? null;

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

  // ---- Private chats are restricted; group chats are not ------------------
  //
  // Rupash's rule, 2026-08-15: only he may talk to MIRA one-to-one. Everyone
  // else asks in a group.
  //
  // The reasoning is about witnesses rather than trust. These answers quote
  // contract values, renewal prices and client contact details; asked in a
  // group, that is visible to colleagues who would notice something being
  // pulled that has no business being pulled. A DM has no such property.
  //
  // Groups stay open deliberately — membership of the group IS the access
  // control there, and it is one people can see and manage themselves.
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
  const inThread = message.chat_type === "group";

  const dmAllowlist = (process.env.MIRA_DM_ALLOWED_OPEN_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (message.chat_type === "p2p" && dmAllowlist.length > 0) {
    if (!senderId || !dmAllowlist.includes(senderId)) {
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
      // Recorded, not dropped: who tried to ask privately is worth knowing.
      await supabase.from("lark_events").insert({
        event_id: eventId,
        event_type: body.header?.event_type ?? null,
        chat_id: chatId ?? null,
        message_id: messageId ?? null,
        sender_id: senderId,
        question,
        status: "rejected",
        error: `direct message from ${senderId ?? "unknown sender"} — not on the DM allowlist`,
      });
      return NextResponse.json({ ok: true, refused: "dm_not_allowed" });
    }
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

  // ---- Answer after responding ------------------------------------------
  const origin = new URL(req.url).origin;
  const serviceToken = process.env.BRAIN_SERVICE_TOKEN;

  waitUntil(
    (async () => {
      // ---- Tell them it landed, before doing the slow part ----------------
      //
      // Rupash's ask, and he is right: a question takes 20-40 seconds to
      // answer, and until now those 40 seconds were indistinguishable from a
      // bot that is broken or was never listening. Someone waiting on silence
      // asks again, or gives up and stops using it.
      //
      // A reaction is the quieter signal — it attaches to the message they
      // already sent rather than adding a line to the chat — but it needs
      // `im:message.reaction`, a scope granted separately from sending. So:
      // try the reaction, and fall back to a short in-thread note when it is
      // unavailable. Whoever grants that scope later gets the nicer behaviour
      // with no code change; whoever does not still gets an acknowledgement.
      //
      // Best-effort throughout. Failing to say "on it" must never stop the
      // actual answer — that would trade a cosmetic problem for a real one.
      if (messageId) {
        try {
          const reacted = await reactToMessage(messageId, "OnIt");
          if (!reacted) {
            await replyToMessage(messageId, "👀 Got it — looking that up now.", inThread);
          }
        } catch (ackErr) {
          console.error("[lark/webhook] could not acknowledge receipt", ackErr);
        }
      }

      let answer = "";
      try {
        const askRes = await fetch(`${origin}/api/brain/ask`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // /api/brain/ask sits behind auth, so the call needs the machine
            // token. Without it this silently answered a redirect page.
            ...(serviceToken ? { "x-brain-service-token": serviceToken } : {}),
          },
          body: JSON.stringify({ question, channel: "lark", employeeExternalId: senderId }),
        });

        const payload = (await askRes.json()) as { answer?: string; error?: string };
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
          .update({ status: "answered", answered_at: new Date().toISOString() })
          .eq("event_id", eventId);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error("[lark/webhook] failed to answer", detail);

        // Say something rather than leave the person waiting on silence.
        // Best-effort: if Lark itself is the thing that's broken, this fails
        // too, and the row still records why.
        try {
          const sorry =
            "Sorry — MIRA couldn't answer that just now. The error has been logged; " +
            "please try again, or ask a colleague to check the Brain's logs.";
          if (messageId) await replyToMessage(messageId, sorry, inThread);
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
