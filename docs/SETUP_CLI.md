# CLI setup

Three logins. Run each **in your own terminal** (PowerShell or Git Bash, either
is fine): they open a browser and wait for you, and an assistant session cannot
answer an interactive prompt.

Credentials are written to your user profile, so my shell picks them up
afterwards. Nothing is pasted into chat, so no secret ends up in a transcript.

Directory does not matter for any of these. They are global.

---

## 1. GitHub

```bash
gh auth login
```

You get five prompts. Answers in order:

| Prompt | Answer |
|---|---|
| `What account do you want to log into?` | **GitHub.com** |
| `What is your preferred protocol for Git operations on this host?` | **HTTPS** |
| `Authenticate Git with your GitHub credentials?` | **Y** |
| `How would you like to authenticate GitHub CLI?` | **Login with a web browser** |
| `First copy your one-time code: XXXX-XXXX` | Copy it, press **Enter**, paste into the browser, **Authorize** |

Confirm:

```bash
gh auth status
```

Expect `Logged in to github.com account <you>`.

> Pick **HTTPS**, not SSH. SSH needs a key on this machine and adds a failure
> mode for nothing: `gh` manages the HTTPS credential itself.

**Unlocks:** repo creation, push, CI, PRs.

---

## 2. Vercel

```bash
vercel login
```

| Prompt | Answer |
|---|---|
| `Log in to Vercel` | **Continue with GitHub** (keeps it to one identity) |
| Browser opens | **Authorize** |

Confirm:

```bash
vercel whoami
```

**Unlocks:** project linking, environment variables, deploys.

---

## 3. Supabase

```bash
npx supabase login
```

Opens a browser, you approve, and it writes an access token locally. If the
browser flow does not fire, it prints a URL and waits for you to paste back a
verification code.

Confirm:

```bash
npx supabase projects list
```

An empty list is fine and expected. An auth error is not.

> Supabase does not support `npm install -g supabase` on Windows, which is why
> everything here goes through `npx`. That is the supported path, not a
> workaround.

**Unlocks:** project creation, migrations, seeding, key retrieval.

---

## What happens next, without further prompting

Once all three report success:

1. `gh repo create verz-company-brain --private --source=. --push`
2. Confirm the CI run goes green
3. `npx supabase projects create` in **ap-southeast-1 (Singapore)**
4. `npx supabase link` then `npx supabase db push` — applies migrations 0001 to 0005
5. Seed with `supabase/seed.sql`
6. Write the resulting URL and keys into `apps/web/.env.local` and into Vercel's
   environment
7. `vercel link` and deploy

### On deploying before the auth layer exists

`/api/brain/client/[id]` still has no authentication. Deploying now is
acceptable **only because the database holds nothing real**: migrations plus
`seed.sql`, which is the fictional "ABC Pte Ltd" fixture.

The rule that follows from that: **authentication lands before the first real
client record is synced**, not before the first deploy. If the Lark sheet import
runs before the middleware is in, that ordering has been broken and real client
names, emails and mobiles are on a public URL.

---

## Remaining credentials

These go into `apps/web/.env.local`, which is already created and git-ignored.
Replace each `FILL_ME`.

| Variable | Where |
|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com → API keys |
| `LARK_APP_ID` / `LARK_APP_SECRET` | Lark console → Credentials & Basic Info. See `docs/LARK_APP_SETUP.md` |
| `FRESHDESK_DOMAIN` / `FRESHDESK_API_KEY` | Freshdesk → Profile Settings → API Key |

`LARK_SHEET_TOKEN` and `LARK_SHEET_ID` are already filled from your sheet URL.
Supabase values I fill in myself after step 3.
