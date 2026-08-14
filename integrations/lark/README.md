# Lark integration

Lark is the employee-facing interface to the Company Brain (Phase 4). This
folder documents the Lark-side setup; the receiving code lives in
`apps/web/app/api/integrations/lark/webhook/route.ts`.

## Setup steps (Lark Open Platform / Feishu)

1. Create a custom app at https://open.larksuite.com (or open.feishu.cn for
   the China-hosted product — confirm which one Verz's Lark tenant uses).
2. Enable the **Bot** capability so the app can be @-mentioned in chats.
3. Under **Event Subscriptions**, set the request URL to
   `https://<your-brain-host>/api/integrations/lark/webhook` and subscribe to
   `im.message.receive_v1` (message received). Lark will send a one-time
   `url_verification` challenge — the webhook route already handles this.
4. Copy the App ID, App Secret and Verification Token into the Brain's
   environment as `LARK_APP_ID`, `LARK_APP_SECRET`, `LARK_VERIFICATION_TOKEN`.
   If event encryption is enabled, also set `LARK_ENCRYPT_KEY` and add
   decryption in the webhook route before parsing the body (not implemented
   in the stub — Lark's events are sent in plaintext by default).
5. Grant the bot the `im:message` and `im:message:send_as_bot` scopes so it
   can post replies back into chats.
6. Publish the app to the Verz Lark workspace (internal apps in Lark still
   need an explicit publish/approval step by a tenant admin).

## Employee → client identity mapping

The webhook currently passes `event.sender.sender_id.union_id` straight
through as `employeeEmail`, which is wrong — Lark's union_id is not an
email. Before going live, add a lookup table (or a Supabase column on
`employees`, e.g. `lark_user_id`, already present in the 0001 migration) that
maps Lark's `open_id`/`union_id` to the matching `employees.id`, and resolve
that in the webhook instead of assuming it's an email address.

## Reply delivery (not yet implemented)

The webhook stub logs the answer instead of sending it. To actually reply,
call Lark's `POST /open-apis/im/v1/messages?receive_id_type=chat_id` using a
`tenant_access_token` obtained via
`POST /open-apis/auth/v3/tenant_access_token/internal` with the app
id/secret. This needs a real registered Lark app to test against, so it's
left as a documented TODO rather than a guessed implementation.
