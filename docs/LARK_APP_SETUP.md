# Lark custom app setup

Complete walkthrough, with Verz's actual values filled in. This app serves two
purposes and is built once: reading the domain/hosting/SSL sheet (Phase 2), and
the Maintenance Brain bot (Phase 5).

> **Faster route: use the official CLI instead of the console.**
> `npx @larksuite/cli@latest install`, then
> `lark-cli config init --new --brand lark`. That creates and configures the app
> through a device-code browser flow and stores credentials in the OS keychain,
> replacing steps 1, 2 and 4 below. **`--brand lark` is not optional**: the
> default is `feishu`, which generates an `open.feishu.cn` URL that will never
> authenticate a `larksuite.com` account.
>
> Missing scopes then surface as error `99991672` with a console link that
> pre-fills exactly what to grant, which is more reliable than picking scopes by
> hand. The Verz app created this way is `cli_aaf4124798f89ee6`.
>
> The manual walkthrough below still applies if the CLI is unavailable, and
> steps 5 and 6 (release approval, document collaborator) are required either
> way.

## Your values

| Thing | Value |
|---|---|
| Tenant | `verzdesign.sg.larksuite.com` |
| Product | **Lark international**, not Feishu. Console and API host are `larksuite.com`, never `feishu.cn` |
| Developer console | https://open.larksuite.com/app |
| API host | `https://open.larksuite.com` |
| Sheet URL | `https://verzdesign.sg.larksuite.com/sheets/EQg5sSWnehTZmmtsvodlGmObg4c?sheet=aGF9OW` |
| `spreadsheetToken` | `EQg5sSWnehTZmmtsvodlGmObg4c` |
| `sheetId` | `aGF9OW` |

The token and sheet id come straight out of the URL: everything after `/sheets/`
is the token, and the `sheet=` query parameter is the tab.

---

## Step 1: Create the app

1. Go to https://open.larksuite.com/app and sign in with a Verz account.
2. Click **Create Custom App** (not a Marketplace app: custom apps are private
   to the tenant and skip store review).
3. Name: `Verz Company Brain`
   Description: `Reads renewal records and answers maintenance questions for Verz staff.`
4. Create.

You land on the app detail page. The left menu is where everything below lives.

## Step 2: Copy the credentials

**Credentials & Basic Info** in the left menu.

Copy **App ID** and **App Secret**. These become `LARK_APP_ID` and
`LARK_APP_SECRET` in `apps/web/.env.local`.

Treat the secret like a password. It goes in `.env.local`, which is
git-ignored, or into Vercel's environment variables. Never into the repo.

## Step 3: Add the permissions

**Permissions & Scopes** in the left menu. Search each scope by name and add it.

**Needed now, for reading the sheet:**

| Scope | Why |
|---|---|
| `sheets:spreadsheet:read` | Read spreadsheet values. Read-only on purpose: nothing we build should be able to write to the renewals sheet. |
| `drive:drive:readonly` | Lark checks Drive-level permission on the containing file as well as the sheet scope. Without it you get a 403 that looks like a sheets problem. |

> The exact string is `sheets:spreadsheet:read`. Not `:readonly`, which is what
> the general docs imply and what this file said before the API corrected it
> with `99991672 app_scope_not_applied`. Worth trusting the error over the docs
> here: it names the exact missing scope and links straight to the grant page.

**Needed for Phase 5, add now to avoid a second approval round:**

| Scope | Why |
|---|---|
| `im:message` | Receive messages so the bot can be @-mentioned |
| `im:message:send_as_bot` | Post answers back into the chat |
| `contact:user.base:readonly` | Resolve a Lark user id to a person, so the Brain knows who is asking |

Adding all five now means one approval, not two.

## Step 4: Enable the bot capability

**Add Features** in the left menu → **Bot** → Add.

Not needed for the sheet, needed for Phase 5. Doing it now keeps it in the same
release.

## Step 5: Publish and get it approved

**App Release** → **Create a version** → set a version number → **Submit for
release**.

**A tenant admin must approve this.** Permissions do not take effect until a
version containing them is released, so this step is not optional and it is the
part with a queue in front of it. If you are not a Lark admin, this is the
person to chase.

> Note: adding a scope later always requires a *new* release and a *new*
> approval. That is why step 3 adds all five up front.

## Step 6: The step everyone misses

**Grant the app access to the sheet itself.**

Scopes give the app permission to use the Sheets API in general. They do **not**
give it access to any particular document. Without this step every call returns
403 with a permission error, and the natural assumption is that the scopes are
wrong. They are not.

1. Open the sheet: https://verzdesign.sg.larksuite.com/sheets/EQg5sSWnehTZmmtsvodlGmObg4c
2. **Share** (top right)
3. Search for the app by its name, `Verz Company Brain`
4. Add it with **Can view**

Read-only, deliberately. Nothing in this programme should be able to modify the
renewals sheet.

## Step 7: Verify before handing anything over

Run this and confirm it returns data. Replace the two credential values.

```bash
# 1. Get a token (valid 7200s / 2 hours)
curl -s -X POST https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal \
  -H "Content-Type: application/json" \
  -d '{"app_id":"<APP_ID>","app_secret":"<APP_SECRET>"}'
```

Expect `{"code":0,"msg":"ok","tenant_access_token":"t-...","expire":7200}`.
A non-zero `code` means the credentials are wrong or the app is unreleased.

```bash
# 2. Read the sheet metadata, confirming access to this specific document
curl -s https://open.larksuite.com/open-apis/sheets/v2/spreadsheets/EQg5sSWnehTZmmtsvodlGmObg4c/metainfo \
  -H "Authorization: Bearer <TENANT_ACCESS_TOKEN>"
```

Expect a sheet list including `aGF9OW`. **A 403 here means step 6 was skipped**,
not that the scopes are wrong.

```bash
# 3. Read the first rows
curl -s "https://open.larksuite.com/open-apis/sheets/v2/spreadsheets/EQg5sSWnehTZmmtsvodlGmObg4c/values/aGF9OW!A1:N20" \
  -H "Authorization: Bearer <TENANT_ACCESS_TOKEN>"
```

If step 3 returns the header row and the first records, the setup is complete.

---

## API reference for the sync

Host `https://open.larksuite.com`, auth `Authorization: Bearer <tenant_access_token>`.

| Purpose | Endpoint |
|---|---|
| Token | `POST /open-apis/auth/v3/tenant_access_token/internal` |
| Sheet list / metadata | `GET /open-apis/sheets/v2/spreadsheets/{token}/metainfo` |
| Read one range | `GET /open-apis/sheets/v2/spreadsheets/{token}/values/{sheetId}!{A1range}` |
| Read several ranges | `GET /open-apis/sheets/v2/spreadsheets/{token}/values_batch_get` |

### Token handling

`expire` is 7200 seconds. Lark also caches server-side: asking again with more
than 30 minutes remaining returns the *same* token, and a new one is only issued
under 30 minutes. So a client that refetches per request is not getting fresh
tokens, just burning rate limit.

Cache it and refresh at a threshold, which is what
`apps/web/lib/integrations/token-cache.ts` exists for. The same primitive covers
Xero's 30-minute token in Phase 7 and Google's 1-hour service-account JWT in
Phase 4. Build it once.

> `automation/n8n/workflows/01-morning-expiry-check.json` currently reads
> `LARK_TENANT_ACCESS_TOKEN` as a static environment variable. That workflow
> breaks two hours after it is set up. It needs the same refresh path.

### Reading a hierarchical sheet

The values API returns a flat 2D array. The parent/child structure in the sheet
is **not** in the response as nesting: child rows come back with empty leading
cells. Reconstruct the hierarchy by carrying the last non-empty Task Description
forward as `parent_company_name`.

See `docs/DATA_SOURCES.md` for the column list, the observed vocabularies, and
the nine data-quality issues to expect.
