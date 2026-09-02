import { createTokenCache } from "./token-cache";

/**
 * Lark client, scoped to what the Company Brain needs.
 *
 * Tenant is verzdesign.sg.larksuite.com, which is Lark **international**, so the
 * host is open.larksuite.com. open.feishu.cn is the China product and will not
 * authenticate these credentials.
 *
 * Setup, scopes and the collaborator step: docs/LARK_APP_SETUP.md
 */

const LARK_HOST = "https://open.larksuite.com";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. See docs/LARK_APP_SETUP.md for where to get it, ` +
        `and put it in apps/web/.env.local (git-ignored).`
    );
  }
  return value;
}

/**
 * tenant_access_token, valid 7200s.
 *
 * Lark caches this server-side too: asking again with more than 30 minutes left
 * returns the same string, and a new one is only minted under 30 minutes. So
 * refetching per request buys nothing and spends rate limit. Cached here at a
 * 10-minute refresh-ahead.
 */
const tenantToken = createTokenCache("lark", async () => {
  const res = await fetch(`${LARK_HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: requireEnv("LARK_APP_ID"),
      app_secret: requireEnv("LARK_APP_SECRET"),
    }),
  });

  if (!res.ok) {
    throw new Error(`[lark] token request failed: HTTP ${res.status} ${await res.text()}`);
  }

  const body = (await res.json()) as {
    code: number;
    msg: string;
    tenant_access_token?: string;
    expire?: number;
  };

  // Lark signals failure with HTTP 200 and a non-zero body code, so checking
  // res.ok alone is not enough.
  if (body.code !== 0 || !body.tenant_access_token) {
    throw new Error(
      `[lark] token request rejected: code=${body.code} msg=${body.msg}. ` +
        `Usually means wrong credentials, or the app has not been released yet.`
    );
  }

  return { token: body.tenant_access_token, expiresInSeconds: body.expire ?? 7200 };
});

interface LarkEnvelope<T> {
  code: number;
  msg: string;
  data?: T;
}

/**
 * The FULL response envelope, for the handful of Lark endpoints that put their
 * payload beside `data` instead of inside it.
 *
 * `larkGet` below returns `body.data`, which is right for almost everything
 * here. `/open-apis/bot/v3/info` is not one of those: it answers
 * `{code, msg, bot:{...}}` with no `data` field at all, so reading it through
 * `larkGet` yields undefined — silently, because undefined is a perfectly
 * ordinary "not found" everywhere else.
 *
 * That cost a near-miss worth recording. The mention gate fails closed on a
 * missing bot id, so this exact unwrapping mismatch would have left MIRA silent
 * in every group while the code read as a working fix. It was caught only by
 * testing the POSITIVE case — mention MIRA, expect her to answer — after the
 * negative case already passed. **A gate that correctly refuses everything is
 * indistinguishable from a gate that works, until you test the thing it is
 * supposed to let through.**
 */
async function larkGetEnvelope<T>(path: string): Promise<LarkEnvelope<T>> {
  const call = async () =>
    fetch(`${LARK_HOST}${path}`, {
      headers: { Authorization: `Bearer ${await tenantToken.get()}` },
    });

  let res = await call();

  // A 401 means the token died earlier than advertised. Drop it and retry once;
  // anything beyond that is a real failure, not an expiry problem.
  if (res.status === 401) {
    tenantToken.invalidate();
    res = await call();
  }

  if (res.status === 403) {
    throw new Error(
      `[lark] 403 on ${path}. If the scopes are granted and the app is released, ` +
        `the app has not been added as a collaborator on the document. ` +
        `See step 6 of docs/LARK_APP_SETUP.md — this is the usual cause and it ` +
        `is not a scope problem.`
    );
  }

  if (!res.ok) {
    throw new Error(`[lark] GET ${path} failed: HTTP ${res.status} ${await res.text()}`);
  }

  const body = (await res.json()) as LarkEnvelope<T>;
  if (body.code !== 0) {
    throw new Error(`[lark] GET ${path} rejected: code=${body.code} msg=${body.msg}`);
  }

  return body;
}

/** The `data` payload, which is where all but a couple of endpoints put it. */
async function larkGet<T>(path: string): Promise<T> {
  return (await larkGetEnvelope<T>(path)).data as T;
}

export interface SheetMeta {
  sheetId: string;
  title: string;
  rowCount: number;
  columnCount: number;
}

/** Tabs in a spreadsheet, with their dimensions. */
export async function getSpreadsheetSheets(spreadsheetToken: string): Promise<SheetMeta[]> {
  const data = await larkGet<{
    sheets: Array<{
      sheetId: string;
      title: string;
      rowCount: number;
      columnCount: number;
    }>;
  }>(`/open-apis/sheets/v2/spreadsheets/${spreadsheetToken}/metainfo`);

  return (data.sheets ?? []).map((s) => ({
    sheetId: s.sheetId,
    title: s.title,
    rowCount: s.rowCount,
    columnCount: s.columnCount,
  }));
}

/**
 * Read an A1 range as a 2D array.
 *
 * The renewals sheet is visually hierarchical (a company row with indented child
 * rows) but the API returns it flat: child rows simply have an empty first cell.
 * Rebuild the grouping by carrying the last non-empty Task Description forward.
 * See docs/DATA_SOURCES.md.
 *
 * @param a1Range e.g. "A1:N500" — the sheet id is prefixed for you.
 */
export async function readSheetRange(
  spreadsheetToken: string,
  sheetId: string,
  a1Range: string
): Promise<unknown[][]> {
  const range = encodeURIComponent(`${sheetId}!${a1Range}`);
  const data = await larkGet<{ valueRange?: { values?: unknown[][] } }>(
    `/open-apis/sheets/v2/spreadsheets/${spreadsheetToken}/values/${range}`
  );
  return data.valueRange?.values ?? [];
}

// ---------------------------------------------------------------------------
// Messaging — how the Maintenance Agent answers in chat
// ---------------------------------------------------------------------------

/**
 * POST helper. Separate from larkGet rather than generalised into it because
 * the failure modes differ: a GET 403 is almost always the collaborator step,
 * while a POST 403 on messaging is almost always a missing `im:message:send_as_bot`
 * scope. Saying the right thing at the right time is worth the duplication.
 */
async function larkPost<T>(path: string, payload: unknown): Promise<T> {
  const call = async () =>
    fetch(`${LARK_HOST}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await tenantToken.get()}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
    });

  let res = await call();
  if (res.status === 401) {
    tenantToken.invalidate();
    res = await call();
  }
  if (res.status === 403) {
    throw new Error(
      `[lark] 403 on ${path}. For messaging this is normally a missing scope — ` +
        `the bot needs im:message:send_as_bot (and im:message for replies). ` +
        `Grant it, then RELEASE A NEW VERSION: scope changes do not take effect ` +
        `until the app version is published.`
    );
  }
  if (!res.ok) {
    throw new Error(`[lark] POST ${path} failed: HTTP ${res.status} ${await res.text()}`);
  }

  const body = (await res.json()) as LarkEnvelope<T>;
  // Lark returns HTTP 200 with a non-zero code on failure, so res.ok is not
  // sufficient — the same trap the token call above guards against.
  if (body.code !== 0) {
    throw new Error(`[lark] POST ${path} rejected: code=${body.code} msg=${body.msg}`);
  }
  return body.data as T;
}

/**
 * Reply in-thread to the message that triggered us.
 *
 * Threading matters for a bot that answers slowly: by the time an answer comes
 * back (20-40s for a multi-tool question) the chat has usually moved on, and an
 * un-threaded reply reads as a non-sequitur. Replying to the original message
 * keeps the question and answer together.
 */
/**
 * Lark's rich-text envelope for a markdown body.
 *
 * `msg_type: "text"` does NOT render markdown — asterisks show up as
 * asterisks, and a markdown table arrives as a wall of pipes. That is what
 * MIRA's first answers looked like in the chat. Markdown needs the `post`
 * type with a single `md` tag.
 *
 * Verified against Lark's own request shape rather than inferred:
 *   lark-cli im +messages-reply --markdown "**bold**" --dry-run
 *   -> {"msg_type":"post",
 *       "content":"{\"zh_cn\":{\"content\":[[{\"tag\":\"md\",\"text\":\"**bold**\"}]]}}"}
 *
 * The `zh_cn` key is a locale bucket, not a language choice — Lark falls back
 * to it for every locale, and it is what Lark's own CLI emits. English text
 * inside it renders as English.
 */
function markdownPost(text: string): Record<string, unknown> {
  return {
    msg_type: "post",
    content: JSON.stringify({ zh_cn: { content: [[{ tag: "md", text }]] } }),
  };
}

/**
 * Send the same text three ways, cheapest concession first.
 *
 * Each fallback drops one nicety and keeps the message: rich text becomes
 * plain, threaded becomes un-threaded. None of this is worth losing an answer
 * over — a badly formatted answer is annoying, a missing one is a broken bot.
 */
function replyAttempts(text: string, replyInThread: boolean): Record<string, unknown>[] {
  const thread = replyInThread ? { reply_in_thread: true } : {};
  const plain = { msg_type: "text", content: JSON.stringify({ text }) };
  const attempts = [
    { ...markdownPost(text), ...thread }, // what we want
    { ...plain, ...thread }, // markdown refused
  ];
  if (replyInThread) attempts.push(plain); // threading refused too
  return attempts;
}

export async function replyToMessage(
  messageId: string,
  text: string,
  replyInThread = false
): Promise<void> {
  const attempts = replyAttempts(text, replyInThread);
  let lastError: unknown;
  for (const [i, body] of attempts.entries()) {
    try {
      await larkPost(`/open-apis/im/v1/messages/${messageId}/reply`, body);
      if (i > 0) console.warn(`[lark] reply fell back to attempt ${i + 1}:`, lastError);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Interactive cards — 16.A.15, the surface that lets an answer be revised
// ---------------------------------------------------------------------------

/**
 * PATCH helper, for the one endpoint that takes one.
 *
 * Separate from `larkPost` for the same reason `larkPost` is separate from
 * `larkGet`: the failure modes differ and the message should say the right
 * thing. A patch that is refused is almost never a scope problem — `im:message`
 * covers it and is held — it is the card missing `update_multi`, the message
 * being older than 14 days, or a rate limit on that one message.
 */
async function larkPatch<T>(path: string, payload: unknown): Promise<T> {
  const call = async () =>
    fetch(`${LARK_HOST}${path}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${await tenantToken.get()}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
    });

  let res = await call();
  if (res.status === 401) {
    tenantToken.invalidate();
    res = await call();
  }
  if (!res.ok) {
    throw new Error(`[lark] PATCH ${path} failed: HTTP ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as LarkEnvelope<T>;
  // HTTP 200 with a non-zero code is how Lark reports every one of the four
  // interesting refusals here (230031 = older than 14 days, and the
  // update_multi / identity / rate-limit codes), so res.ok is not sufficient.
  if (body.code !== 0) {
    throw new Error(
      `[lark] PATCH ${path} rejected: code=${body.code} msg=${body.msg}. ` +
        `Usual causes: the card was sent without config.update_multi, the message ` +
        `is more than 14 days old (230031), or this message is over its 5 QPS update limit.`
    );
  }
  return body.data as T;
}

/**
 * Send an interactive card as a reply, and return the id needed to patch it.
 *
 * RETURNS THE ID OR NULL, NEVER THROWS. A card is an optimisation on top of a
 * text reply that already works, so every reason it might not send — no scope,
 * a bad card body, Lark being slow — has to degrade into "answer the way we
 * always did" rather than into a lost answer. The caller reads a null as
 * "no card, use the text path", which is the behaviour this repo shipped for a
 * year.
 */
export async function sendInteractiveCardReply(
  messageId: string,
  card: unknown,
  replyInThread = false
): Promise<string | null> {
  try {
    const data = await larkPost<{ message_id?: string }>(
      `/open-apis/im/v1/messages/${messageId}/reply`,
      {
        msg_type: "interactive",
        content: JSON.stringify(card),
        ...(replyInThread ? { reply_in_thread: true } : {}),
      }
    );
    return data?.message_id ?? null;
  } catch (err) {
    console.warn("[lark] could not send an interactive card, falling back to text:", err);
    return null;
  }
}

/** The same, when there is no message to reply to. */
export async function sendInteractiveCard(
  chatId: string,
  card: unknown
): Promise<string | null> {
  try {
    const data = await larkPost<{ message_id?: string }>(
      "/open-apis/im/v1/messages?receive_id_type=chat_id",
      { receive_id: chatId, msg_type: "interactive", content: JSON.stringify(card) }
    );
    return data?.message_id ?? null;
  } catch (err) {
    console.warn("[lark] could not send an interactive card, falling back to text:", err);
    return null;
  }
}

/**
 * Replace the content of a card this app already sent.
 *
 * `PATCH /open-apis/im/v1/messages/:message_id` — 1000/min and 50/s app-wide,
 * and **5 QPS on one message**, which is the cap that matters because every
 * patch in an answer lands on the same card. `lib/integrations/lark-card.ts`
 * holds the throttle that keeps a run under it, and the reasoning for the
 * number.
 *
 * Returns a boolean rather than throwing, same contract as `leaveChat` and for
 * the same reason: a failed progress update is cosmetic, and the caller's
 * fallback — post the answer as text — is what actually has to happen.
 */
export async function patchInteractiveCard(messageId: string, card: unknown): Promise<boolean> {
  try {
    await larkPatch(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
      content: JSON.stringify(card),
    });
    return true;
  } catch (err) {
    console.warn(`[lark] could not patch card ${messageId}:`, err);
    return false;
  }
}

/**
 * React to a message with an emoji, e.g. to signal "seen, working on it".
 *
 * Quieter than a second message: a reaction attaches to what the person
 * already sent instead of adding a line to the conversation. Rupash asked for
 * one or the other; this is the nicer half when it is available.
 *
 * NEEDS ITS OWN SCOPE (`im:message.reaction`, granted separately from
 * sending), so callers must treat failure as normal rather than exceptional —
 * see the fallback in the webhook route. Returns whether it worked instead of
 * throwing, because "no reaction scope" is a configuration state, not an
 * error worth a stack trace on every single question.
 *
 * emoji_type comes from Lark's fixed vocabulary, not arbitrary unicode.
 */
/*
 * NOT CURRENTLY CALLED. The Lark webhook used this to acknowledge a question
 * until 2026-08-17, when Rupash replaced it with a named line ("🔎 MIRA is on
 * it...") after seeing it in a real chat: Lark reactions come from a fixed
 * vocabulary, so the emoji said nothing about who reacted or why. Kept because
 * the helper is correct and the scope-detection below is the awkward part to
 * rewrite — but do not re-wire it into the acknowledgement path without asking.
 */
export async function reactToMessage(messageId: string, emojiType: string): Promise<boolean> {
  try {
    await larkPost(`/open-apis/im/v1/messages/${messageId}/reactions`, {
      reaction_type: { emoji_type: emojiType },
    });
    return true;
  } catch {
    return false;
  }
}

/** Send a new message to a chat or user, when there's nothing to reply to. */
export async function sendMessage(
  receiveId: string,
  text: string,
  receiveIdType: "chat_id" | "open_id" | "user_id" | "email" = "chat_id"
): Promise<void> {
  // Same markdown-then-plain fallback as replyToMessage: rich text if Lark
  // accepts it, plain if it does not, never nothing.
  const path = `/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`;
  try {
    await larkPost(path, { receive_id: receiveId, ...markdownPost(text) });
  } catch (err) {
    console.warn("[lark] markdown send refused, falling back to plain text:", err);
    await larkPost(path, {
      receive_id: receiveId,
      msg_type: "text",
      content: JSON.stringify({ text }),
    });
  }
}

// ---------------------------------------------------------------------------
// Contacts — the staff directory
// ---------------------------------------------------------------------------

export interface LarkUser {
  open_id: string;
  name?: string;
  en_name?: string;
  email?: string;
  enterprise_email?: string;
  status?: {
    is_frozen?: boolean;
    is_resigned?: boolean;
    is_activated?: boolean;
    is_exited?: boolean;
  };
}

/**
 * One person, read fresh from Lark.
 *
 * The contact events carry the changed user in their payload, and this
 * deliberately ignores that and re-reads instead. Two reasons: the payload
 * shape differs between created/updated/deleted and would need three code
 * paths that can each drift, and a re-read is authoritative where a payload is
 * a snapshot from whenever the event was queued. One extra call is a cheap
 * price for one code path that cannot go stale.
 */
/**
 * MIRA's OWN open_id, so a group message can be checked for "was I actually
 * asked?".
 *
 * Rupash, 2026-08-17, having watched MIRA react to a message Maria addressed to
 * Poonam: *"MIRA should only react and give answer once anyone in the group tag
 * MIRA and ask question."*
 *
 * The mention array in an incoming message carries `id.open_id` per mention, so
 * the check is an id comparison — NOT a name match. A name match would break
 * the moment the app is renamed, and worse, it would answer for anyone the
 * tenant happens to call MIRA.
 *
 * CACHED FOREVER on purpose: a bot's open_id is fixed for the life of the app,
 * and this sits on the path of every group message. `null` is cached too, but
 * only as a miss that gets retried, so a transient failure does not disable
 * mention checking for the life of the process.
 */
let cachedBotOpenId: string | null = null;
export async function getBotOpenId(): Promise<string | null> {
  if (cachedBotOpenId) return cachedBotOpenId;
  try {
    // larkGetEnvelope, NOT larkGet: this endpoint returns `bot` beside `code`
    // and `msg`, with no `data` wrapper. Read through larkGet it comes back
    // undefined, the gate fails closed, and MIRA goes silent in every group.
    const body = (await larkGetEnvelope<unknown>("/open-apis/bot/v3/info")) as {
      bot?: { open_id?: string };
    };
    cachedBotOpenId = body.bot?.open_id ?? null;
    return cachedBotOpenId;
  } catch (err) {
    console.warn("[lark] could not read the bot's own open_id:", err);
    return null;
  }
}

export async function getLarkUser(openId: string): Promise<LarkUser | null> {
  try {
    const data = await larkGet<{ user: LarkUser }>(
      `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`
    );
    return data.user ?? null;
  } catch (err) {
    // Outside the app's data range, or genuinely deleted. Either way there is
    // nothing to sync and the nightly job will reconcile it.
    console.warn(`[lark] could not read user ${openId}:`, err);
    return null;
  }
}

/**
 * A group chat's name, for the console.
 *
 * Best-effort by design. A chat id is unique and sufficient for the access
 * decision, but "oc_d9d1e5a9fc76b303..." is unreadable, and an approval screen
 * listing ten of those is one nobody can use. So the name is decoration: if
 * Lark will not give it, the row is still written with the id alone rather than
 * the whole join being abandoned over a cosmetic field.
 */
export async function getChatName(chatId: string): Promise<string | null> {
  try {
    const data = await larkGet<{ name?: string }>(
      `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`
    );
    return data.name?.trim() || null;
  } catch (err) {
    console.warn(`[lark] could not read chat ${chatId}:`, err);
    return null;
  }
}

/**
 * Remove the bot from a group chat.
 *
 * `members/me` is the bot acting on itself, which is why this needs only
 * `im:chat.members:bot_access` and not the owner-level chat scopes — verified
 * against the live version's 23 scopes before this was written, rather than
 * shipped and discovered as a 403 in production.
 *
 * Returns a boolean instead of throwing: leaving is the second half of refusing
 * an unauthorised group, and the first half (saying so, and recording it) is
 * the half that matters. A bot that announced it is not allowed here and then
 * failed to leave is a visible, reportable state. An exception that aborts the
 * handler before the record is written is not.
 */
export async function leaveChat(chatId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${LARK_HOST}/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members/me`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${await tenantToken.get()}` },
      }
    );
    const body = (await res.json()) as { code?: number; msg?: string };
    if (body.code !== 0) {
      console.error(`[lark] could not leave ${chatId}: code=${body.code} msg=${body.msg}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[lark] could not leave ${chatId}:`, err);
    return false;
  }
}

/**
 * Is this person a working member of staff, per Lark?
 *
 * The twin of isActiveInLark() in scripts/sync-lark-users.mjs — the scripts run
 * as plain Node outside the Next module system, so the rule exists twice.
 * KEEP THEM IN STEP: if they disagree, a webhook and the nightly sync will
 * fight over the same person's access, one deactivating and the other
 * restoring, every night.
 *
 * Permissive by design: only flags Lark actually sets count against someone,
 * so a field nobody knows about yet cannot silently suspend the team.
 */
export function isActiveInLark(user: LarkUser): boolean {
  const s = user.status ?? {};
  if (s.is_frozen || s.is_resigned || s.is_exited) return false;
  if (s.is_activated === false) return false;
  return true;
}

/**
 * Everyone in a group chat — roadmap 2.4.4.3.
 *
 * ── WHY THIS IS AN ACCESS QUESTION, NOT A ROSTER ──────────────────────────
 *
 * The item's own words: *"who can see these answers is the question approval
 * is really asking."* Approving a group is not approving the people who ask in
 * it — the whitelist already handles that, per asker, on every message. It is
 * approving **everyone who will READ the reply**, and nothing in this system
 * has ever been able to name them.
 *
 * That gap is real and one-directional: `/api/brain/ask` checks the ASKER, and
 * MIRA's answer then lands in the chat where every member sees it. A suspended
 * contractor — the five `@dotsquares.com` / `@expericia.com` accounts
 * CLAUDE.md's sync rule deliberately parks outside the whitelist — cannot ask
 * MIRA anything and can read every answer she gives in a group they are in.
 *
 * ── PAGINATED, BECAUSE `member_total` AND `items.length` ARE NOT THE SAME ──
 *
 * Lark returns 20 members a page by default and reports `member_total`
 * separately. Reading `items.length` as the size of the group would understate
 * any chat with 21 people in it, and understating who can see an answer is the
 * one direction this must not fail in. Capped, because an unbounded loop
 * against a chat with thousands of members is a page nobody can render either.
 *
 * Returns [] rather than throwing: this decorates an approval screen that must
 * still work when Lark is unreachable, and the caller renders "could not read"
 * rather than an empty group — the distinction `client_360`'s null-vs-empty
 * rule already makes everywhere else here.
 */
export async function getChatMembers(
  chatId: string,
  maxPages = 5
): Promise<{ members: Array<{ openId: string; name: string | null }>; total: number | null; truncated: boolean } | null> {
  try {
    const members: Array<{ openId: string; name: string | null }> = [];
    let pageToken: string | undefined;
    let total: number | null = null;
    let pages = 0;

    do {
      const qs = new URLSearchParams({ page_size: "100", member_id_type: "open_id" });
      if (pageToken) qs.set("page_token", pageToken);
      const data = await larkGet<{
        items?: Array<{ member_id?: string; name?: string }>;
        page_token?: string;
        has_more?: boolean;
        member_total?: number;
      }>(`/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members?${qs}`);

      for (const it of data.items ?? []) {
        if (it.member_id) members.push({ openId: it.member_id, name: it.name?.trim() || null });
      }
      // Read from the FIRST page and keep it: Lark reports the whole-group
      // total on every page, and taking the last one would be the same number
      // written more times.
      if (total === null && typeof data.member_total === "number") total = data.member_total;
      pageToken = data.has_more ? data.page_token : undefined;
      pages++;
    } while (pageToken && pages < maxPages);

    return { members, total, truncated: Boolean(pageToken) };
  } catch (err) {
    console.warn(`[lark] could not read members of ${chatId}:`, err);
    return null;
  }
}
