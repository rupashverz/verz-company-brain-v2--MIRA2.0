# Lark Base → Brain, real-time (setup steps for Rupash)

Ten minutes in the Lark UI. After this, a change to a renewal record reaches
the Brain in seconds instead of waiting for someone to run the sync by hand.

The endpoint is **built, deployed and tested** — it only needs the Lark side
wiring up, which is the part I can't do (it's your Base, in your tenant).

---

## Why this works here

Lark Base has its own Automation engine with a **Send HTTP request** action.
A plain Lark *Sheet* does not — that distinction is the whole reason this is
possible, and the renewals data has always been a Base (the sync reads it
with `base +record-list` against a base token, despite the `/sheets/` URL).

---

## Step 1 — open Automation on the renewals Base

Open the Base → **Automations** (top right) → **Create automation**.

## Step 2 — the trigger

Pick one. Create **three separate automations** if you want full coverage:

| Trigger | Catches |
|---|---|
| When record is created | a new domain/hosting/SSL line |
| When record is updated | any edit to an existing line |
| When field changes → `Status`, `Date of Expiry` | renewals specifically |

Start with **When record is updated**. It's the one that matters most, and
it's easier to confirm it works before adding the others.

## Step 3 — the action

Choose **Send HTTP request**, then:

**URL**
```
https://verz-company-brain.vercel.app/api/integrations/lark/base-webhook
```

**Method:** `POST`

**Headers** — two of them:
```
Content-Type: application/json
x-lark-webhook-secret: <the secret I'll send you separately>
```

> The secret is already set on the server. I'm not putting it in this file
> because this file is in the git repo. Ask me and I'll send it to you
> directly.

**Body** — insert the record's fields using Lark's field picker. `record_id`
is the only one strictly required; send as many of the others as the form
lets you:

```json
{
  "record_id": "{{Record ID}}",
  "parent_record_id": "{{Parent items}}",
  "task_description": "{{Task Description}}",
  "domain_linked": "{{Domain Linked}}",
  "provider": "{{Provider}}",
  "start_date": "{{Start Date}}",
  "date_of_expiry": "{{Date of Expiry}}",
  "status": "{{Status}}",
  "renew_note": "{{Renew Note}}",
  "price": "{{Price}}",
  "years_purchased": "{{Yrs Purchased}}",
  "poc_name": "{{POC Name}}",
  "email_address": "{{Email Address}}",
  "contact_no": "{{Contact No.}}",
  "address": "{{Address}}",
  "remarks": "{{Remarks}}"
}
```

The exact placeholder syntax depends on your Lark version — use the field
picker rather than typing `{{...}}` by hand. **Send whatever fields the form
offers; leaving some out is safe.** Only the keys actually present are
written, so an automation that sends just `record_id` and `status` updates
the status and touches nothing else.

## Step 4 — turn it on and test

Enable the automation, then edit any renewal record in the Base (change a
Status, say). Tell me and I'll confirm it arrived — every call is written to
the `audit_logs` table with the record id, so I can show you the evidence
rather than saying "looks fine".

---

## What it does on arrival

1. Checks the secret in constant time; anything else gets a 401.
2. Writes only the fields the payload actually contained.
3. Works out which client the record belongs to: **the parent record first,
   then a domain match** — never by name. Matching clients on names is what
   created the fictional "Ace" client out of three unrelated businesses.
4. If it can't resolve a client confidently, it **stores the record and says
   so** rather than guessing, and the next full sync links it properly with
   the whole family for context.
5. Never downgrades an existing client link — one record carries less
   context than the full sync had.

## What it deliberately does NOT do

- **It never writes back to Lark.** Read-only stays read-only.
- **It can't fetch the record from Lark to fill in gaps.** The deployed app
  authenticates as the bot, and the bot still lacks `base:*` permissions —
  only your own login can read the Base, which is why the bulk sync runs
  interactively on my side. So the payload is all it has, and it is honest
  about that rather than inventing values.

## This does not replace the full sync

Keep running `sync-lark.mjs` periodically. The webhook keeps individual
records fresh; the full sync is what resolves families, repairs anything
that arrived without enough context, and runs the 15 integrity checks. They
do different jobs.

---

## Tested before handing over

Against production, not locally:

| Test | Result |
|---|---|
| No secret | 401 |
| Wrong secret | 401 |
| Missing `record_id` | 400 with a clear message |
| Real record, status + expiry only | Updated correctly; description preserved; client resolved via parent |
| Timezone handling | `2026-09-02T16:00Z` stored as `2026-09-03` (SGT), not a day early |

The test record was restored to its true Lark values afterwards.

One real bug was found by that testing and fixed: a partial payload
originally failed because the write was a blanket upsert, which Postgres
validates as an INSERT and so tripped a NOT NULL column that the payload
hadn't sent. Existing rows are now updated in place.
