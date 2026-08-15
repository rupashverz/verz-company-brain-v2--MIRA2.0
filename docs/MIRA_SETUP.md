# MIRA — what's built, and what you need to do

**MIRA** — *Maintenance Intelligence & Records Assistant, by Rupash Pratap*.

The bot staff will @-mention in Lark to ask about clients, renewals and
tickets.

**The name is "MIRA" and nothing longer.** The expansion belongs in the app's
**Description** field, which Lark shows directly beneath the name on the bot's
profile card and in the app directory — visible to anyone who wants it,
without turning every @-mention into a mouthful.

**The code is finished and deployed.** What's missing is the Lark app itself
— which only you can create, because it needs tenant-admin rights in your
Lark org.

---

## Scopes still to grant (Phase 4b)

Two more, and one pre-filled link covers both:

<https://open.larksuite.com/page/scope-apply?clientID=cli_aaf5e328dc389ee6&scopes=contact%3Acontact%3Areadonly%2Cim%3Achat.members%3Abot_access>

| Scope | For |
|---|---|
| `contact:contact:readonly` | reading the staff directory **with email addresses** |
| `im:chat.members:bot_access` | the "MIRA was added to a group" event, so an unauthorised add can be refused |

**`contact:contact:readonly`, not `contact.base`.** The narrower
`contact:contact.base:readonly` enumerates people but does not reliably return
email addresses, and Rupash confirmed every Verz user has one. Emails are what
MIRA-Web matches on, so without them a person would be recognised in Lark and
refused on the web — the confusing half-locked-out state that is worth one
wider scope to avoid, and a second approval round to discover.

Then **Events & Callbacks → add `im.chat.member.bot.added_v1`**, and
**Create Version → Release**. Scopes and events both only take effect on a
released version.

`contact:contact.base:readonly` is the narrowest of the five Lark would
accept — established by probing rather than picked from documentation:

```
GET /contact/v3/users/find_by_department  -> 99991672
  accepts: contact:contact.base:readonly, contact:contact:access_as_app,
           contact:contact:readonly, contact:contact:readonly_as_app
```

It may not include email addresses. That is survivable — MIRA identifies
people in Lark by `open_id`, which it does return. It only matters for
MIRA-Web, which matches by email; `npm run sync:users` says so explicitly if
no emails come back, and `contact:contact:readonly` is the wider scope that
includes them if it turns out to matter.

## Status: live, waiting to be added to a chat

**2026-08-15.** The app exists (`MIRA`, Verz Design tenant), the credentials
are in Vercel, and the chain was tested end to end against production.
Measured, not assumed:

| Check | Result |
|---|---|
| URL verification, correct token | `{"challenge":"..."}` ✅ |
| URL verification, wrong token | `401 Invalid verification token` ✅ |
| Event with a forged token | `401 Unauthorized` ✅ |
| Ack latency, warm (Lark allows 3s) | **0.59 / 0.65 / 0.81s** ✅ |
| Ack latency, cold start | 1.94s — still inside the window ✅ |
| Duplicate delivery of one event | `{"ok":true,"duplicate":true}` ✅ |
| `@_user_1` placeholder stripped | question logged as `when does momentum.asia hosting expire?` ✅ |
| App credentials → tenant token | `code: 0`, valid 7200s ✅ |
| Messaging scopes live | `GET /im/v1/chats` → `code: 0` ✅ |
| **Chats MIRA belongs to** | **0 — this is the remaining step** |

The end-to-end test deliberately used a fabricated `message_id`, so nothing
was ever delivered to a real person or chat. It failed at exactly one point —
Lark rejecting `om_INVALID_SELFTEST` as not a real message id — which is the
proof that everything before it worked: authentication, the claim, the
question, the answer, and the reply call itself.

**What's left: make MIRA reachable, then talk to it.** That is yours to do;
nothing in this system can add a bot to your chats.

### Access policy: DMs are Rupash's only; groups are open

Rupash's rule, 2026-08-15: **only he may chat with MIRA privately. Everyone
else asks in a group.**

The reasoning is about witnesses rather than trust. These answers quote
contract values, renewal prices and client contact details. Asked in a group,
that is visible to colleagues who would notice something being pulled that has
no business being pulled. A one-to-one chat has no such property. Groups stay
open on purpose — membership of the group *is* the access control there, and
it is one people can see and manage themselves.

Enforced in the webhook on the event's `chat_type`, and **inert until
`MIRA_DM_ALLOWED_OPEN_IDS` is set** — an empty allowlist means "no policy
configured" and preserves current behaviour, rather than locking out the
person trying to set it up. Someone outside the list who DMs MIRA gets a
polite redirect to a group, and the attempt is recorded in `lark_events` with
status `rejected`.

**A Lark `open_id` is scoped PER APP, which is why this cannot just be
hardcoded.** The id already on file for Rupash (`ou_6a08…`) was issued to
lark-cli's app, not to MIRA — pasting it here would match nobody and silently
deny him. His id as MIRA sees it arrives with his first DM, in
`lark_events.sender_id`. One env var then closes it.

### A direct message works — a group is not required

Two ways to reach it, and they behave differently:

| | How you ask | What MIRA receives |
|---|---|---|
| **Direct message** | just type — no `@` needed | every message you send it |
| **Group chat** | `@MIRA when does …` | **only** messages that @-mention it |

The group behaviour is the sane default, not a limitation: a bot that read
every message in every group it sat in would be both noisy and a privacy
question nobody has asked for. Lark does have a broader "all group messages"
permission; we deliberately do not request it.

A DM is the easier first test, because there is no @-mention to get wrong.

**Note on `GET /im/v1/chats`:** it lists **groups** the bot belongs to, so a
bot reachable only by DM still reports zero. Do not read a zero there as
"nobody can talk to it" — that inference was made once and it was wrong.

### If MIRA is not findable in search at all

Three things gate reachability, and all three are on your side:

1. **The version must be released.** While the app shows `Pending release`,
   the whole configuration is staged — the event subscription does not fire
   and the bot cannot be found.
2. **Availability must include you.** Set during release; if the visibility
   scope is empty, the bot exists and nobody can see it.
3. **The message-receive scopes must be granted.** When you subscribe to
   `im.message.receive_v1`, the console lists the exact permissions that event
   requires and offers to add them — tick them there rather than guessing at
   scope names, since they differ for p2p and for group @-mentions.

---

## What you need to do (kept as the record of how it was set up)

### 1. Create the app

<https://open.larksuite.com/app> (the **larksuite.com** console — your tenant
is `verzdesign.sg.larksuite.com`, which is Lark international. `feishu.cn` is
the China product and its credentials will not work here.)

Create a **Custom App** with exactly these two fields:

| Field | Value |
|---|---|
| **App name** | `MIRA` |
| **Description** | `Maintenance Intelligence & Records Assistant — by Rupash Pratap` |

The description is the line Lark renders under the name on the bot's profile
card, which is where you wanted the full form. Keep the name itself short:
it is what people type after `@` every time they ask something.

An icon helps too — staff pick a bot out of a member list by its avatar long
before they read either field.

### 2. Add the bot capability

**Features → Bot → Enable.**

### 3. Grant these scopes

**Use this link — it opens the console with all of them pre-selected:**

<https://open.larksuite.com/page/scope-apply?clientID=cli_aaf5e328dc389ee6&scopes=im%3Amessage.p2p_msg%3Areadonly%2Cim%3Amessage.group_at_msg%3Areadonly%2Cim%3Amessage%2Cim%3Amessage%3Asend_as_bot%2Cim%3Amessage.reactions%3Awrite_only%2Cbase%3Arecord%3Aread%2Capplication%3Aapplication%3Aself_manage>

Lark generates these `scope-apply` URLs itself — its own permission errors
return one. That is a far better instruction than a description of a menu,
which is what the earlier version of this section was, and which did not
match what Rupash actually saw on screen.

| Scope | Why |
|---|---|
| **`im:message.p2p_msg:readonly`** | **receive direct messages — the one that was missing** |
| `im:message.group_at_msg:readonly` | receive group messages that @-mention MIRA |
| `im:message` | required alongside reactions |
| `im:message:send_as_bot` | reply in chat |
| `im:message.reactions:write_only` | the 👀 acknowledgement on receipt |
| `base:record:read` | renewals sync, off a personal login |
| `application:application:self_manage` | lets the CLI read this app's own configuration |

**The receive scope is the important one, and this doc previously got it
wrong.** It listed `im:message` "to read the message that mentions the bot" —
that is the send/reaction scope, not a receive scope. Confirmed against
Lark's own event metadata:

```
$ lark-cli event schema im.message.receive_v1
Required Scopes:
  - im:message.p2p_msg:readonly
Required Console Events (must be enabled in developer console):
  - im.message.receive_v1
```

Without it Lark simply does not deliver the event. Nothing arrives, nothing
errors, and the bot is silent in a way no amount of checking the endpoint can
explain — which is exactly what happened.

`application:application:self_manage` is there so this stops being guesswork:
with it, `lark-cli --profile mira auth scopes` can read the app's real
configuration instead of anyone reasoning from screenshots.

### 4. Point events at the endpoint

**Events & Callbacks → Event Subscription.**

Request URL:
```
https://verz-company-brain.vercel.app/api/integrations/lark/webhook
```

Leave **Subscription mode** on *"Send notifications to developer's server"*
(not "persistent connection" — that mode needs a process holding an open
socket, which a serverless app cannot do).

Click **Save**. It should verify immediately.

> **If you see "Challenge code didn't get response"** — that was a real bug on
> our side, fixed on 2026-08-15. Lark refuses to save the URL until the
> challenge succeeds, and the endpoint used to require the verification token
> before answering... which is on this same page, behind a Save that will not
> complete. There was no order in which those two steps worked. The endpoint
> now answers the challenge when no token is configured yet. Real events are
> still rejected until the token is set, so nothing is left open.

Then subscribe to: **`im.message.receive_v1`** (Message received).

### 5. Send me three values

From **Credentials & Basic Info**:

- **App ID**
- **App Secret**
- **Verification Token** (on the Events & Callbacks page)

I'll put them into Vercel, redeploy, and you can re-run the URL verification
— it will pass. If there's an **Encrypt Key**, send that too and I'll wire
decryption; leave it blank if you'd rather not.

### 6. Release a version

**Version Management & Release → Create version → submit for release.**

Scope changes **do not take effect until a version is released.** This is the
step most often missed, and the symptom is a confusing 403 on messaging when
the scopes plainly look granted.

### 7. Add the bot to a group and try it

@-mention it and ask something real:

- *"When does momentum.asia hosting expire?"*
- *"What renewals expire in the next 30 days?"*
- *"Tell me everything about Sree Narayana Mission before I call them."*

---

## What happens when a question arrives

1. The verification token is checked in constant time; anything else gets 401.
2. The event is **claimed by inserting its id** into `lark_events`. That
   insert is the lock — a duplicate delivery loses the race and stops.
3. **Lark gets its 200 in well under a second** (measured: 0.82s).
4. Only *then* does the question get answered, and the reply is posted back
   **in-thread**.
5. The row records the question, the outcome, and any error.

### Why acking first mattered

Lark retries if it doesn't get a 200 within **3 seconds**. A real question
takes **20–40 seconds** — several database lookups plus model time. The
previous version waited for the whole answer before responding, so it was
*guaranteed* to be retried, and every question would have been answered two
or three times in the chat.

Fixing the timeout alone wouldn't have been enough, because Lark can
redeliver anyway. The `lark_events` primary key is the actual guarantee.

---

## Already handled

- **@-mention noise** — Lark sends `@_user_1 when does abc.com expire?`. Left
  in, the search would hunt for a client called "@_user_1". It's stripped.
- **In-thread replies** — after 30 seconds the chat has moved on; an
  un-threaded answer reads as a non-sequitur.
- **Failures speak** — if something breaks, the bot apologises in-thread
  rather than leaving the person on silence, and the reason is logged.
- **Attribution** — Lark identifies people by `open_id`, not email. The
  original code passed that id through *as* an email, which matches nobody
  and labels every Lark question "anonymous". It now matches
  `employees.lark_user_id`, and an unmatched asker stays honestly anonymous.

## Known gap

`employees` has **one row**, so nobody will be attributed yet. Populating it
with the team's `lark_user_id` is a small job worth doing once the bot is
live and you can see who's asking.

## Separately: the bot and the renewals Base — one tick-box, real payoff

The renewals sync reads Lark under **your login**, not the app's, which is
why it is the one sync that cannot be scheduled anywhere: it depends on a
token sitting in your keychain.

Verified 2026-08-15 by running it, not by reading documentation:

    lark-cli base +record-list --base-token <production> --table-id <t> --as bot

    -> {"ok":false,"identity":"bot","error":{"subtype":"app_scope_not_applied",
        "code":99991672,"missing_scopes":["base:record:read"], ...}}

The request REACHED Lark's API and was rejected purely on scope. So --as bot
already mints a tenant token from the stored app secret, with no user session
and no keychain involved. The only thing missing is the scope.

So `base:record:read` in step 3 is not housekeeping — it is the whole fix.
After that: release the version, I add `--as bot` to the sync, and Lark
joins the schedule alongside Laravel and Freshdesk.

**Confirmed 2026-08-15, and it is now the only thing left for the sync.** The
scope landed — the error changed, which is the proof:

```
before the grant:  99991672  app_scope_not_applied
                             missing_scopes: ["base:record:read"]
after the grant:   91403     "you don't have permission"
```

A different failure, not the same one. `91403` means MIRA now holds the API
permission but has no access to that particular Base **document** — Lark gates
Base documents separately from API scopes, exactly as suspected.

**Fix: open the renewals Base → Share → add MIRA** (search the app by name)
with view access. Then the sync can run as the app instead of under a personal
login, and it can finally be scheduled.
