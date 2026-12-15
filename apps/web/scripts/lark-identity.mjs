/**
 * Which Lark identity a sync script runs as — decided in ONE place.
 *
 * ── WHY THIS IS A MODULE AND NOT TWO COPIES OF A ONE-LINER ────────────────
 *
 * `sync-lark.mjs` carried this as a private `larkIdentityArgs()`. When the
 * wiki sync was automated (2026-09-02) it needed the same decision, and a
 * second copy of "how do we authenticate to Lark" is the shape this
 * repository keeps getting burned by — two callers ranking one corpus
 * differently, two definitions of what date is correct, two copies of the
 * feedback window. Authentication is a worse place for it than most, because
 * the two copies would diverge silently and only under the identity you are
 * not testing with.
 *
 * ── THE TWO SYNCS HAVE DIFFERENT POLICIES, AND THAT IS THE POINT ──────────
 *
 * They are not duplicates to be merged into one behaviour; they are at
 * different stages of the same migration, and `requireBot` says which:
 *
 *   `sync-lark.mjs`      requireBot: true   — Base access moved to the app
 *                        entirely (2026-08-15, `base:record:read` + the app
 *                        added as a Base collaborator). The workflow comment
 *                        is explicit that no user-identity path is left to
 *                        accidentally take: a bad config must fail loudly,
 *                        not fall back to a browser OAuth prompt that would
 *                        hang a runner until its timeout killed it.
 *
 *   `sync-lark-wiki.mjs` requireBot: LARK_WIKI_AS_BOT === "1" — MID-
 *                        MIGRATION. It has run under Rupash's own OAuth since
 *                        it was written, and forcing bot before the app holds
 *                        the scopes would break the working manual sync in
 *                        order to fix the automated one. The workflow sets
 *                        that variable; a laptop does not, and keeps the user
 *                        session.
 *
 * **THE SWITCH IS AN EXPLICIT VARIABLE, NOT `LARK_CLI_PROFILE`, AND THAT WAS
 * A BUG BEFORE IT WAS A DESIGN.** The first version gated on the profile
 * being set, on the reasoning that only CI sets one. `.env.local` sets it
 * too — so the very first local dry-run silently switched identity and failed
 * on a scope, breaking a working manual sync to automate it. A switch has to
 * be something a caller turns ON for this purpose, never a variable that
 * happens to correlate with the environment you had in mind.
 *
 * **FLIP THE WIKI SYNC TO `requireBot: true` ONCE BOTH SCOPES ARE RELEASED
 * AND ONE NIGHTLY RUN HAS GONE GREEN**, then delete `LARK_WIKI_AS_BOT`.
 * Leaving it conditional forever is how the divergence below becomes
 * permanent. The two scopes, MEASURED against `cli_aa0cc727d379ded2` on
 * 2026-09-02 by running the sync rather than by reading the API docs:
 * `docx:document:readonly` (`docs +fetch`, the 14 SOPs) and
 * `sheets:spreadsheet:read` (`sheets +workbook-info`, the Domain & Hosting
 * price table, which is a Lark SHEET and needs its own reader). The wiki
 * scopes are already granted — `+node-get` and `+node-list` both passed.
 *
 * ── THE DIVERGENCE IS REAL AND IS NOT PRETENDED AWAY ──────────────────────
 *
 * While a script can run as either identity, a bug reachable only under bot
 * identity does not appear on a laptop. What holds that down is that
 * `LARK_CLI_PROFILE=<profile> node scripts/<sync>.mjs` reproduces CI's
 * identity locally — which is how the wiki sync's missing scope was found
 * before it ever ran nightly, rather than as a red job at 03:00.
 *
 * ── SCOPES LIVE ON THE RELEASED VERSION, NOT ON THE APP ───────────────────
 *
 * A scope granted and not re-released leaves the live app on the old
 * snapshot — the trap that once left MIRA with `events: []` through several
 * rounds of "I approved it". A 99991672 is never fixed in this file.
 *
 * `lark-cli` names the app id and every missing scope in that error, so the
 * error IS the instruction — read it rather than guessing which scope a call
 * needs. Measured 2026-09-02 against `cli_aa0cc727d379ded2`: `wiki +node-get`
 * and `wiki +node-list` already passed and `docs +fetch` did not, which is
 * three different answers for three calls in one script.
 */

/**
 * The identity flags to append to every `lark-cli` invocation.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ requireBot?: boolean }} [opts]
 * @returns {string[]} `[]` whenever `requireBot` is false — the profile is
 *   irrelevant then. Otherwise `["--as","bot"]`, plus `--profile` if one is
 *   configured to say which app.
 */
export function larkIdentityArgs(env, opts = {}) {
  // `requireBot` ALONE decides the identity. `LARK_CLI_PROFILE` only says
  // WHICH app once bot has been chosen — it is not the switch, and the first
  // version of this file wrongly used it as one. See the header.
  if (!opts.requireBot) return [];
  const profile = env?.LARK_CLI_PROFILE;
  return ["--as", "bot", ...(profile ? ["--profile", profile] : [])];
}

/** True when this process will talk to Lark as the app rather than as a
 * person. Exported so a script can say which identity it ran under in its own
 * log — a sync that fails on a permission should not leave you guessing whose
 * permission it was. */
export function isBotIdentity(env, opts = {}) {
  return Boolean(opts.requireBot);
}

/**
 * WHAT THE CLI SAID, IN PREFERENCE TO WHAT WE ASKED IT.
 *
 * ── THE NIGHT THIS COST ───────────────────────────────────────────────────
 *
 * `execFileSync` throws when a command exits non-zero, and its message is the
 * COMMAND LINE it ran. lark-cli, meanwhile, prints a perfectly good JSON
 * explanation on stdout and THEN exits 1. So every caller was catching the
 * question and throwing away the answer.
 *
 * On 2026-09-10 the wiki sync failed and the 06:30 report said:
 *
 *   Command failed: npx @larksuite/cli@latest wiki +node-list --space-id ...
 *
 * which is the script quoting its own command line back. The real reason,
 * `code 20008, The user does not exist`, was sitting in the discarded stdout
 * and took reading the raw Actions log to find. A failure that cannot say why
 * is one somebody has to reproduce before they can begin.
 *
 * ── WHY IT LIVES HERE AND NOT IN EACH SYNC ────────────────────────────────
 *
 * Because there were two copies of the caller and only one got fixed first,
 * which is the duplication this repository keeps paying for -- the contact
 * form heuristic existed twice and the second copy had missed a fix the first
 * one got. One definition, used by both.
 *
 * @param {unknown} err the error execFileSync threw
 * @param {string[]} args the arguments that were passed, for naming the call
 * @returns {Error} carrying the CLI's own explanation, profile redacted
 */
export function larkCliError(err, args = []) {
  const said = String(err?.stdout ?? "") + String(err?.stderr ?? "");
  const at = said.indexOf("{");
  let why = said.slice(0, 400);
  if (at !== -1) {
    try {
      const parsed = JSON.parse(said.slice(at));
      why = JSON.stringify(parsed.error ?? parsed).slice(0, 400);
    } catch {
      /* not JSON after all; the raw text still beats the command line */
    }
  }
  // THE PROFILE IS A SECRET IN CI, masked in the workflow log, so it must not
  // be reintroduced through an error message that gets printed or notified.
  const safe = why.replace(/--profile\s+\S+/g, "--profile <redacted>");
  const called = args.filter((a) => !a.startsWith("--") && !a.startsWith("@")).slice(0, 2).join(" ");
  return new Error(`lark-cli ${called || "call"} failed: ${safe || "no output at all"}`);
}

/**
 * IS THIS LARK SAYING "TOO BUSY, ASK AGAIN"?
 *
 * Matches the explanation `larkCliError` puts in the message, so pass it the
 * error a call threw AFTER it has been through `larkCliError`. Anything else
 * (a missing scope, a permission, a bad id) is NOT a rate limit and must fail
 * on the first try: retrying a real error only delays the real message.
 */
export function isLarkRateLimit(err) {
  return /rate_limit|"code":\s*429/.test(String(err?.message ?? err));
}

function waitSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * RUN ONE lark-cli CALL, AND ASK AGAIN IF LARK SAYS IT IS BUSY.
 *
 * ── WHY THIS LIVES HERE ────────────────────────────────────────────────────
 *
 * On 2026-11-11 the wiki sync died on its first call with
 * `rate_limit, code 429, retryable: true` -- the tenant token endpoint was
 * busy -- and got a retry. The main Lark sync did not, and from 2026-12-15 it
 * failed the same way on every run, at its first call, losing the whole night
 * over a condition Lark itself labels retryable. Two copies of the caller, one
 * of them fixed: the same shape as `larkCliError` above, so the retry lives in
 * the same file and both callers use it.
 *
 * `call` must throw the error AFTER `larkCliError` has wrapped it, because
 * that wrapper is what puts Lark's own explanation in the message.
 *
 * Synchronous on purpose: both callers are inside synchronous code and the
 * calls are execFileSync. Waits 5s, 10s, 20s, 40s plus up to 2s of jitter, so
 * a second run refused at the same moment does not come back at the same
 * moment. Five attempts, then the last error is thrown unchanged.
 *
 * @param {() => T} call one lark-cli invocation
 * @param {{attempts?: number, log?: (s: string) => void, wait?: (ms: number) => void}} [opts]
 * @returns {T}
 * @template T
 */
export function retryOnLarkRateLimit(call, opts = {}) {
  const { attempts = 5, log = console.log, wait = waitSync } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      return call();
    } catch (err) {
      if (!isLarkRateLimit(err) || attempt >= attempts) throw err;
      const waitMs = 5000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 2000);
      log(`  Lark rate limit (attempt ${attempt}/${attempts}), waiting ${Math.round(waitMs / 1000)}s`);
      wait(waitMs);
    }
  }
}
