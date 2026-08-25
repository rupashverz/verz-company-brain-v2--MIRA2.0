import type { SupabaseClient } from "@supabase/supabase-js";
// `.ts` on a relative import, deliberately. `probe-access-context.mjs` loads
// this module with raw Node, which does no extension resolution — the exact
// trap CLAUDE.md records making the whole `lib/brain/llm/` tree untestable, and
// which `scripts/check-eval-imports.mjs` exists to catch. `lib/settings.ts`
// already imports `./supabase.ts` the same way, and `allowImportingTsExtensions`
// is on, so the bundler is happy either way; raw Node is not.
import { refreshSettings, settingOrEnv } from "../settings.ts";

/**
 * Who is asking, and what they may do.
 *
 * ONE resolver, used by every entry point — /api/brain/ask, the Lark webhook,
 * the client-360 route, the middleware and the admin console. Permission
 * logic reimplemented in two places is how a system ends up giving two
 * different answers to the same question, which this project has already been
 * bitten by once (a JS domain normalizer that disagreed with its SQL twin and
 * silently created duplicate clients on every run).
 *
 * The actual resolution lives in Postgres — `employee_capabilities()`,
 * migration 0029 — so the database, the API and any future admin screen agree
 * by construction rather than by discipline.
 *
 * ── ONE ROUND TRIP, NOT FOUR (16.B.16.4, migration 0113) ────────────────────
 *
 * 16.B.16 measured the pre-model path of every question: `channels` →
 * `employees` → `employee_capabilities()` → `assistant_tools`, four round
 * trips at **301ms each in production** — 1,204ms against a 28.4s median
 * answer, **4.23%**. 16.B.16.3 then proved the WORK is nearly free and the
 * TRIPS are the whole price: `employee_capabilities()` for one person is +7ms,
 * and the same resolver for all 126 employees inside ONE trip is +24ms.
 *
 * So this file no longer asks five questions. `resolve_access_context()`
 * answers all of them at once, and it takes the LARK OPEN_ID rather than an
 * employee id — which is the entire reason it is one trip instead of two.
 *
 * **What did not change is which side decides.** The function REPORTS facts;
 * the code below applies them in the order 15.3.3 fixed. That ordering is
 * load-bearing and is the reason the reach check was not simply folded into
 * `employee_capabilities` in the first place — see `resolveIdentityFromContext`.
 *
 * ── 16.D.4: WHICH TABLE `p_lark_open_id` IS MATCHED AGAINST MOVED, AND ─────
 * ── THIS FILE DID NOT HAVE TO CHANGE FOR IT TO HAPPEN ──────────────────────
 *
 * A Lark open_id is scoped PER APP — CLAUDE.md records this deployment's own
 * super admin drifting silently from v1's app id to MIRA 2.0's, repaired only
 * because sync-lark-users.mjs happens to re-match on email as a fallback.
 * Migration 0138 gives that fact a real table, `employee_channel_identities`
 * (employee x channel_kind x external_id), and teaches `resolve_access_context`
 * to match `p_lark_open_id` against it as well as against the legacy
 * `employees.lark_open_id` column. Nothing in THIS file changed to make that
 * true: the split two paragraphs up — the function reports, this file decides
 * — means a caller here never knew which table backed the report in the first
 * place, so moving that table out from under it is invisible on this side by
 * construction. See migration 0138 for the full reasoning, including why the
 * legacy column stays live rather than being dropped in the same change.
 */

/**
 * Capability keys, mirroring the `capabilities` table.
 *
 * `department.<key>` (16.B.11, migration 0129) is level 1: may this person
 * address the named DEPARTMENT's agents at all — separate from
 * `employee_departments` row-visibility membership (0123) and separate from
 * `role_assistants` reach to one specific agent (0108, level 2). One literal
 * per department, added by hand the same way `roles` and every other
 * capability already are (0046 added two roles by hand; 0123 said of
 * `departments` itself "a department is added when a department is added") —
 * not a template type, so a typo in a capability key is still a compile
 * error. The next department adds its own `department.<key>` literal here in
 * the same migration that seeds its `capabilities` row.
 *
 * `department.read.<key>` (16.F.7, migration 0146) is a DIFFERENT axis, not a
 * finer-grained version of the one above: may this person see the named
 * DEPARTMENT's unpublished, owned ROWS without being a member of it — an
 * explicit grant composing with `employee_department_keys()`/
 * `department_row_visible()` (0123), never with the ask-gate. "Shared + own"
 * is the default; this capability is "anything wider," and unlike
 * `department.maintenance` it is seeded to NOBODY by default (see 0146) —
 * every holder is a deliberate per-person (or per-role) decision, never a
 * behaviour-preserving carry-over. The next department adds its own
 * `department.read.<key>` literal here in the same migration that adds its
 * `department.<key>` one.
 */
export type Capability =
  | "client.records"
  | "client.money"
  | "renewals"
  | "tickets"
  | "portfolio"
  | "knowledge"
  | "admin"
  | "department.maintenance"
  | "department.read.maintenance";

/**
 * 16.F.14 — `CapabilitySet` and `ToolNameSet`, branded so the two are no
 * longer interchangeable AT THE TYPE LEVEL.
 *
 * Named as remaining work in security-context.ts's own header since 16.F.10
 * (2026-08-25): `capabilities` and `allowedTools` were both plain
 * `Set<string> | undefined` — the SAME runtime type — so the one place that
 * writes both (`buildSecurityContext`) could have the two lines swapped and
 * still compile. Only a behavioural fixture (`evals/security-context.mjs`
 * §1, two sets sharing no member) caught that before. A swap is now a TYPE
 * ERROR — proven by temporarily swapping the two lines in
 * `buildSecurityContext` and watching `tsc` refuse it; see the struck
 * 16.F.14 entry in docs/ROADMAP.md for the exact error text.
 *
 * A PHANTOM BRAND, not a new class or a runtime wrapper. `CapabilitySet` and
 * `ToolNameSet` ARE `Set<Capability>`/`Set<string>` at runtime — same
 * methods, same iteration, same `instanceof Set` — with a `__brand` property
 * that exists ONLY in the type system: nothing ever reads or writes it, and
 * TypeScript adds nothing to the compiled output for an intersection with a
 * literal type. Every existing `.has()`, `.size`, spread and `for...of` call
 * site on either field keeps working completely unchanged.
 *
 * `CapabilitySet` reuses the real `Capability` union above rather than
 * widening to `Set<string>` — `Capability` already exists here as a closed
 * union, so a capability set stays nominally distinct from a tool-name set
 * AND keeps catching a typo'd capability key the way `Set<Capability>`
 * always did. `ToolNameSet` has no equivalent union to reuse: tool names are
 * dynamic — read from `assistant_tools.tool_name` and the tool registry in
 * `tools.ts`, not a fixed literal set — so it brands `Set<string>` directly.
 *
 * CONSTRUCTED ONLY BY `asCapabilitySet`/`asToolNameSet` below, which is
 * where every REAL capability set and tool-name set in this codebase
 * actually originates: the RPC-backed paths in this file, the legacy
 * fallback paths in this file, and the service-caller exemption's
 * `ALL_CAPABILITIES`. Every other file that touches either type —
 * `security-context.ts`, `tools.ts`, `policy.ts`, `session-memory.ts`,
 * `persistent-memory.ts` — receives an already-branded value from here (or
 * copies/intersects one, in `security-context.ts`) and never constructs one
 * from raw, untyped data; most of those files import only the TYPE, which is
 * erased at compile time and costs them nothing at runtime.
 */
export type CapabilitySet = Set<Capability> & { readonly __brand: "CapabilitySet" };
export type ToolNameSet = Set<string> & { readonly __brand: "ToolNameSet" };

/** The ONE place a raw iterable of capability keys becomes a `CapabilitySet`. */
export function asCapabilitySet(source: Iterable<Capability>): CapabilitySet {
  return new Set(source) as CapabilitySet;
}

/** The ONE place a raw iterable of tool names becomes a `ToolNameSet`. */
export function asToolNameSet(source: Iterable<string>): ToolNameSet {
  return new Set(source) as ToolNameSet;
}

export interface BrainIdentity {
  /** The resolved person, or null when nobody could be matched. */
  employee: {
    id: string;
    full_name: string;
    email: string | null;
    role_key: string | null;
    is_super_admin: boolean;
  } | null;
  capabilities: CapabilitySet;
  /** n8n, Dify and the scheduled jobs — machines, not people. */
  isServiceCaller: boolean;
  /** May this caller use the Brain at all? */
  allowed: boolean;
  /**
   * Which of the named agent's tools this person may be offered — 16.B.16.4,
   * bounded by the agent's data sources since 16.B.12 (migration 0117).
   *
   * Resolved in the SAME trip that resolved the person, so `allowedToolNames`
   * costs nothing when the identity already carries the answer for the agent
   * being asked about. Carries the agent key it was resolved FOR, because a
   * cached tool list handed to the wrong agent is a permission bug that reads
   * like a feature — `mira` and a Phase F specialist are different tool sets.
   *
   * Undefined means "not resolved here": a pure service caller, a caller that
   * named no agent, or the legacy fallback path below. `allowedToolNames` then
   * queries exactly as it did before.
   */
  tools?: { assistantKey: string; names: ToolNameSet };
  /** Set when `allowed` is false, so a refusal can say something useful. */
  /**
   * Why, when `allowed` is false. See `refusals.ts` for the wording.
   *
   * `no_channel_access` was removed 2026-08-21 (15.0.8). It had sat here since
   * 0029, produced by nothing and switched on by nothing — a reason a reader
   * would handle because the type said it existed. §16.0.5 made channel access real on
   * 2026-08-23 — and it did NOT come back here.
   *
   * It came back as FOUR reasons in `channels.ts` (`channel_unknown`,
   * `channel_paused`, `assistant_paused`, `assistant_retired`), because those
   * need different ACTIONS: a missing row is a bug, a paused channel is a
   * decision, a paused assistant is a wider decision, a retired one is
   * permanent. One `no_channel_access` would have told an operator none of
   * that, and "access denied" for a typo sends somebody hunting a permission
   * that was never the problem.
   *
   * Recorded rather than quietly tidied: the promise was to add the member
   * back, and what happened instead was better. A note that says "done" when
   * something else was done is how a reader ends up looking for a member that
   * is not here.
   */
  reason?: "unknown_person" | "suspended" | "agent_not_permitted" | "department_not_permitted";
}

/**
 * allow_all → an unrecognised person is let through (v1 behaviour).
 * whitelist → only people in `employees` may use the Brain.
 *
 * Defaults to allow_all deliberately. The directory has to be populated from
 * Lark before the gate is flipped, or MIRA goes quiet for the whole team the
 * moment this deploys — including, until the sync runs, for everyone except
 * the seeded super admin. The flip is a config change once the directory
 * looks right, not a deploy.
 */
function accessMode(): "allow_all" | "whitelist" {
  // Trimmed and lowercased before comparing, because the value is typed into a
  // console or piped into `vercel env add` from a Windows shell — and PowerShell
  // appends a carriage return when it pipes. `"whitelist\r" === "whitelist"` is
  // false, so an exact match would have left access control silently OFF while
  // the variable looked correctly set in every listing.
  //
  // That failure mode is the worst available one here: it reads as configured,
  // reports as configured, and enforces nothing.
  // Settings table first, environment second (0061). `settingOrEnv` trims
  // both, so the carriage-return trap above is handled on either path.
  return settingOrEnv("BRAIN_ACCESS_MODE").toLowerCase() === "whitelist"
    ? "whitelist"
    : "allow_all";
}

// Includes every `department.*` AND `department.read.*` key, not just today's
// one of each. A service caller (n8n, Dify, the eval suite) and an unknown
// person under allow_all both mean "grant everything" — leaving either kind of
// department key out would fail them at a gate 16.B.11 or 16.F.7 adds, which
// is exactly the regression each migration's own behaviour-preserving intent
// exists to avoid. `department.read.maintenance` is seeded to NO real person
// or role (0146) — its presence here is not a behaviour change for staff,
// only for the machine/unknown-person population that already read
// everything before either capability existed.
const ALL_CAPABILITIES: Capability[] = [
  "client.records",
  "client.money",
  "renewals",
  "tickets",
  "portfolio",
  "knowledge",
  "admin",
  "department.maintenance",
  "department.read.maintenance",
];

/** What `resolve_access_context()` returns. One row, one jsonb, one trip. */
export interface AccessContext {
  employee: BrainIdentity["employee"];
  capabilities: string[];
  /**
   * NULL when no agent was named — "nothing was asked", which is what every
   * caller did before 15.3.3 and what the eval suites and machine callers
   * still do. Distinct from FALSE, "asked, and the role does not reach it".
   * Only TRUE is permission, so an unexpected null refuses.
   */
  reaches_assistant: boolean | null;
  /**
   * 16.B.11 level 1, migration 0129. Same NULL-vs-FALSE contract as
   * `reaches_assistant`, one level up: NULL when no agent was named, FALSE
   * when one was and this person may not address its owning department,
   * TRUE only on an explicit grant.
   *
   * Genuinely `undefined` is possible here — UNLIKE `reaches_assistant`, which
   * arrived with this function's first version. `reaches_department` (0129)
   * was added to an already-live function, so a database mid-migrate-before-
   * deploy answers with this key simply absent from the jsonb rather than
   * erroring. `resolveIdentityFromContext` treats that as "the gate is not
   * deployed yet" and defers to level 2, not as a refusal.
   */
  reaches_department?: boolean | null;
  tool_names: string[];
}

export interface ResolveIdentityOptions {
  /**
   * A Lark open_id — still the name, because every live caller still passes
   * one and open_ids are the only external channel id resolveIdentity takes
   * today. What changed in 16.D.4 is what happens to it ONCE it reaches the
   * database: resolve_access_context() now matches this value against
   * employee_channel_identities (channel_kind='lark') as well as against
   * employees.lark_open_id directly — see migration 0138. That is a
   * database-layer change this interface does not need to know about: 0113's
   * own split ("the function reports, this file decides") is exactly what
   * lets the source table change under resolve_access_context without this
   * type, resolveIdentityFromContext or resolveIdentity changing at all.
   */
  larkOpenId?: string | null;
  email?: string | null;
  /** e.g. "mira-lark" — scopes channel-specific adjustments. */
  channelKey?: string | null;
  /**
   * Which AGENT is being asked for — 15.3.3.
   *
   * Omitted means "do not check", which is what every caller did before this
   * existed and is what keeps the eval suites and machine callers behaving
   * exactly as they did. The ask route passes it; nothing else does yet.
   */
  assistantKey?: string | null;
  isServiceCaller?: boolean;
}

/**
 * Turn the composite's facts into a decision.
 *
 * SEPARATE FROM THE FETCH ON PURPOSE. `probe-access-context.mjs` has to be
 * able to run the migration's own SQL — before it is applied, over a direct
 * Postgres connection — and then reach exactly this decision logic. A probe
 * that carried its own copy of these branches would prove the copy correct and
 * say nothing about what production does, which is the `readFixtureDates()`
 * lesson: one implementation, two callers.
 */
export function resolveIdentityFromContext(
  ctx: AccessContext,
  opts: Pick<ResolveIdentityOptions, "assistantKey">
): BrainIdentity {
  const employee = ctx.employee ?? null;

  if (!employee) {
    // In allow_all this is v1's behaviour: unknown people get through with
    // everything. In whitelist mode it is the whole point of the feature.
    const permissive = accessMode() === "allow_all";
    return {
      employee: null,
      capabilities: asCapabilitySet(permissive ? ALL_CAPABILITIES : []),
      isServiceCaller: false,
      allowed: permissive,
      reason: permissive ? undefined : "unknown_person",
    };
  }

  const capabilities = asCapabilitySet((ctx.capabilities ?? []) as Capability[]);
  const tools = opts.assistantKey
    ? { assistantKey: opts.assistantKey, names: asToolNameSet(ctx.tool_names ?? []) }
    : undefined;

  // 16.B.11 level 1, migration 0129. Checked BEFORE the level-2 agent check
  // below, mirroring docs/ARCHITECTURE_DECISION.md's own gateway ordering —
  // "① department ② agent ③ data ④ agent→agent ⑤ fields". Reasoning, not
  // habit: once a second department exists, someone refused here needs "you
  // may not ask Maintenance anything", not "your role does not reach MIRA" —
  // the second sentence sends them to fix one agent's grant when the real gap
  // is department-wide. Today, with one department and one agent, the two
  // branches refuse the identical population and the ordering is provably
  // inert — see `department-gate-probe.mjs` for the constructed case where it
  // is not.
  //
  // Same guard as the agent check, for the same reason: `department.*`, like
  // every capability, comes from `role_capabilities`, and `suspended` holds
  // none — without the guard a suspended person would be told "you may not ask
  // Maintenance" instead of the correct, more actionable `suspended`.
  //
  // `!== undefined`, NOT a plain `ctx.reaches_department !== true` —
  // deliberately, and this is a DIFFERENT hazard from the one
  // `isMissingFunction` already covers. `reaches_assistant` arrived in 0113
  // alongside the function's FIRST version, so a database still on the
  // pre-0113 schema fails the RPC call outright (42883/PGRST202) and the
  // whole-function-absence fallback in `resolveIdentity` below catches it.
  // `reaches_department` (0129) is a new KEY on an ALREADY-LIVE function:
  // during the gap between `supabase db push` and the matching deploy going
  // live (CLAUDE.md, "the migrate-before-deploy window" — measured at up to
  // ~90 seconds for a two-row backfill), the OLD function still answers
  // successfully, just without this field — so `ctx.reaches_department` is
  // `undefined`, and a plain `!== true` would refuse every question naming an
  // agent for the whole window: not two mis-stamped log rows this time, but
  // MIRA answering nobody. Absence of the KEY means "the gate is not deployed
  // yet", and defers to level 2 exactly as if 16.B.11 did not exist yet,
  // matching how `isMissingFunction` defers to `resolveIdentityLegacy` for the
  // same class of gap one layer up.
  //
  // `undefined` ONLY, not `typeof x === "boolean"` — a real SQL `null` is a
  // DIFFERENT signal from an absent key, and by this point in the function
  // `employee` is already non-null (the `!employee` branch above returned
  // already), so the `who` CTE matched exactly one row and the function's own
  // `case` can no longer produce null through the "unknown person" path — the
  // same "cannot happen" state `reaches_assistant`'s comment already names.
  // Treating that null as anomalous and refusing, exactly like
  // `reaches_assistant` does, is correct; folding it into "not deployed yet"
  // would fail OPEN on a state that should fail closed.
  const departmentGateLive = ctx.reaches_department !== undefined;
  if (opts.assistantKey && capabilities.size > 0 && departmentGateLive && ctx.reaches_department !== true) {
    return {
      employee,
      capabilities,
      isServiceCaller: false,
      allowed: false,
      reason: "department_not_permitted",
      tools,
    };
  }

  // 15.3.3. Checked AFTER the resolver-error branch in `resolveIdentity` and
  // BEFORE the empty-capabilities branch below, and that ordering is
  // load-bearing.
  //
  // A suspended person's role reaches no agent, so without this ordering they
  // would be told "your role does not reach this agent" — technically true and
  // useless. Suspension is the more actionable answer and keeps priority.
  // Measured before switching this on: the ONLY role with no grant is
  // `suspended`, whose five holders the whitelist already refuses, so this
  // refuses nobody new today.
  //
  // Fails CLOSED: `reaches_assistant` is only permission when it is exactly
  // TRUE. A null — which cannot happen when an agent was named, and would mean
  // the function changed under us — refuses, for the reason given above: a
  // refusal is visible and gets fixed; a silent grant is not.
  if (opts.assistantKey && capabilities.size > 0 && ctx.reaches_assistant !== true) {
    return {
      employee,
      capabilities,
      isServiceCaller: false,
      allowed: false,
      reason: "agent_not_permitted",
      tools,
    };
  }

  return {
    employee,
    capabilities,
    isServiceCaller: false,
    tools,
    // Someone with a role but no capabilities is suspended, and saying so
    // beats "you have no permissions", which reads like a bug.
    allowed: capabilities.size > 0,
    reason: capabilities.size > 0 ? undefined : "suspended",
  };
}

/**
 * THE SERVICE-CALLER EXEMPTION, IN ONE PLACE BECAUSE IT HAS A SCAR.
 *
 * This condition used to be `if (opts.isServiceCaller)` ALONE, and that
 * defeated the whole feature. The Lark webhook is trusted infrastructure, so it
 * authenticates with the service token; it also passes the asker's open_id.
 * Exempting on the token alone meant every question from Lark — the channel
 * this was built for — skipped the whitelist entirely. Switching
 * BRAIN_ACCESS_MODE to whitelist would have changed nothing, while looking like
 * it had.
 *
 * The distinction is what the token actually attests. It says **"this request
 * came from our own infrastructure"**, NOT "this request is on nobody's
 * behalf". When a trusted caller names a person, it is asking ON BEHALF of that
 * person, and the person is who the whitelist is about.
 *
 * So: no identity hint means a genuine machine request — n8n's scheduled
 * digest, Dify, the eval suite — and those stay exempt, because running them
 * through a staff whitelist would break the ticket-briefing workflow the day it
 * is switched on, for a check never meant to apply to them.
 *
 * A FUNCTION RATHER THAN A LINE IN EACH RESOLVER (16.B.16.4). There are now
 * three paths through this file — the composite, the legacy fallback, and the
 * probe running the migration's SQL before it is applied — and this rule
 * copied into three of them is three places for the `&& !namesAPerson` to fall
 * off again. It stays FIRST in every one of them, ahead of any round trip: a
 * machine request names nobody, so there is nothing to resolve.
 *
 * Returns null to mean "this is not a machine request", which is not the same
 * as a refusal.
 */
export function serviceCallerExemption(
  opts: Pick<ResolveIdentityOptions, "larkOpenId" | "email" | "isServiceCaller">
): BrainIdentity | null {
  const namesAPerson = Boolean(opts.larkOpenId || opts.email);
  if (!opts.isServiceCaller || namesAPerson) return null;
  return {
    employee: null,
    capabilities: asCapabilitySet(ALL_CAPABILITIES),
    isServiceCaller: true,
    allowed: true,
  };
}

/**
 * Is this error "the function is not there", as opposed to "the call failed"?
 *
 * The distinction exists for ONE window and is meant to be deleted with it.
 * `supabase db push` is manual and lands immediately; Vercel ships a minute or
 * two later. CLAUDE.md records that gap costing two mis-stamped ledger rows.
 * Pointed the other way — code deployed before 0113 is applied — the cost is
 * not two rows: `resolve_access_context` would error on EVERY question, this
 * resolver would correctly fail closed, and MIRA would refuse all 126 people
 * including the super admin who has to fix it.
 *
 * So absence, and ONLY absence, falls back to the path that ran yesterday.
 * Every other error still fails closed, unchanged. PGRST202 is PostgREST's
 * "no such function"; 42883 is Postgres's.
 */
function isMissingFunction(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  if (code === "PGRST202" || code === "42883") return true;
  return /could not find the function|does not exist/i.test(error.message ?? "");
}

export async function resolveIdentity(
  supabase: SupabaseClient,
  opts: ResolveIdentityOptions
): Promise<BrainIdentity> {
  // Load the policy settings before anything reads them (0061). Cached for 30
  // seconds, so this is a database round trip at most twice a minute rather
  // than once per question, and a failure keeps the previous values instead of
  // falling back to the permissive default.
  await refreshSettings();

  // Machine callers are exempt — but ONLY when there is genuinely no person
  // behind the request. The whole reasoning, and the scar, is on the function.
  const exempt = serviceCallerExemption(opts);
  if (exempt) return exempt;

  // ONE trip. Identity, capabilities, agent reach and the tool list, together.
  const { data, error } = await supabase.rpc("resolve_access_context", {
    p_lark_open_id: opts.larkOpenId ?? null,
    p_email: opts.email ?? null,
    p_assistant_key: opts.assistantKey ?? null,
    p_channel_key: opts.channelKey ?? null,
  });

  if (error) {
    if (isMissingFunction(error)) {
      // The migrate-before-deploy window, and nothing else. See above.
      console.error(
        "[access] resolve_access_context is absent — falling back to the pre-0113 path. " +
          "Apply supabase/migrations/0113_access_context.sql.",
        error
      );
      return resolveIdentityLegacy(supabase, opts);
    }
    // Fail CLOSED on a resolver error. An access check that silently returns
    // "everything" when the database hiccups is worse than one that refuses:
    // the refusal is visible and gets fixed, the silent grant is not.
    //
    // `suspended` rather than `unknown_person`, matching what the old
    // capability-error branch already reported: the person may well be on the
    // list and we could not find out, so telling them they are not on it sends
    // them asking for access they already have.
    console.error("[access] resolve_access_context failed", error);
    return {
      employee: null,
      capabilities: asCapabilitySet([]),
      isServiceCaller: false,
      allowed: false,
      reason: "suspended",
    };
  }

  return resolveIdentityFromContext((data ?? {}) as AccessContext, opts);
}

/**
 * The pre-0113 resolution, kept verbatim. TWO readers, both temporary.
 *
 *   1. `probe-access-context.mjs` — the control arm. Proving the composite
 *      equivalent means running BOTH paths over all 126 real employees, and a
 *      "both" where one side is a transcription written the same day is a
 *      comparison of two things one person believed at once.
 *   2. `resolveIdentity` above, for the deploy-before-migrate window only.
 *
 * NOT a second live definition of who may do what: nothing reaches it while
 * 0113 is applied. **Delete it, and the fallback branch, once 0113 has been
 * live for a release** — the same standing instruction as the `web_ui` channel
 * alias, and for the same reason: a compatibility shim with no expiry becomes
 * a second implementation nobody remembers is there.
 *
 * DELIBERATELY NOT UPDATED FOR 16.D.4. It still matches only
 * `employees.lark_open_id` directly, not `employee_channel_identities` —
 * correct, not stale, because it is reached only when `resolve_access_context`
 * itself is missing (pre-0113 schema), and 0138 is layered strictly on top of
 * 0113. A database old enough to be missing 0113 cannot have 0138 either, so
 * this path never runs against a state where the two tables could disagree.
 * Extending it would be a second implementation of 16.D.4's matching rule for
 * a branch that structurally cannot need it.
 *
 * Four round trips in three waves, which is what 16.B.16 measured at 4.23% of
 * an answer.
 */
export async function resolveIdentityLegacy(
  supabase: SupabaseClient,
  opts: ResolveIdentityOptions
): Promise<BrainIdentity> {
  await refreshSettings();

  const exempt = serviceCallerExemption(opts);
  if (exempt) return exempt;

  let employee: BrainIdentity["employee"] = null;

  // Lark first: an open_id is exact, where an email can be absent or shared.
  if (opts.larkOpenId) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name, email, role_key, is_super_admin, active")
      .eq("lark_open_id", opts.larkOpenId)
      .maybeSingle();
    if (data?.active) employee = pickEmployee(data);
  }

  if (!employee && opts.email) {
    // Through employee_by_email(), so an ALIAS resolves as well as the
    // primary. Someone whose Lark account carries one address but who signs
    // in to MIRA-Web with another would otherwise resolve to nobody — and
    // under whitelist mode that is a member of staff locked out with no
    // obvious cause, since Lark keeps working (it matches on open_id).
    const { data: id } = await supabase.rpc("employee_by_email", { p_email: opts.email });
    if (id) {
      const { data } = await supabase
        .from("employees")
        .select("id, full_name, email, role_key, is_super_admin, active")
        .eq("id", id)
        .maybeSingle();
      if (data?.active) employee = pickEmployee(data);
    }
  }

  if (!employee) {
    const permissive = accessMode() === "allow_all";
    return {
      employee: null,
      capabilities: asCapabilitySet(permissive ? ALL_CAPABILITIES : []),
      isServiceCaller: false,
      allowed: permissive,
      reason: permissive ? undefined : "unknown_person",
    };
  }

  // 15.3.3. Two questions, ONE round trip's worth of latency — which is what
  // 0113 then absorbs entirely.
  const [capsResult, reachResult] = await Promise.all([
    supabase.rpc("employee_capabilities", {
      p_employee_id: employee.id,
      p_channel_key: opts.channelKey ?? null,
    }),
    opts.assistantKey
      ? supabase.rpc("employee_reaches_assistant", {
          p_employee_id: employee.id,
          p_assistant_key: opts.assistantKey,
        })
      : Promise.resolve({ data: true, error: null }),
  ]);
  const { data: rows, error } = capsResult;

  if (error) {
    console.error("[access] employee_capabilities failed", error);
    return {
      employee,
      capabilities: asCapabilitySet([]),
      isServiceCaller: false,
      allowed: false,
      reason: "suspended",
    };
  }

  const capabilities = asCapabilitySet(
    ((rows ?? []) as { capability_key: Capability }[]).map((r) => r.capability_key)
  );

  if (opts.assistantKey && capabilities.size > 0) {
    if (reachResult.error) {
      console.error("[access] employee_reaches_assistant failed", reachResult.error);
    }
    if (reachResult.error || reachResult.data !== true) {
      return {
        employee,
        capabilities,
        isServiceCaller: false,
        allowed: false,
        reason: "agent_not_permitted",
      };
    }
  }

  return {
    employee,
    capabilities,
    isServiceCaller: false,
    allowed: capabilities.size > 0,
    reason: capabilities.size > 0 ? undefined : "suspended",
  };
}

/**
 * The five fields `BrainIdentity` declares, and not the sixth the query needs.
 *
 * The old code assigned the whole selected row, so `employee` also carried
 * `active` at runtime — undeclared, always true by construction, and read by
 * nothing. 0113 returns the declared shape, so this keeps the legacy path
 * returning the same object rather than leaving the probe to explain a
 * difference that means nothing.
 */
function pickEmployee(row: {
  id: string;
  full_name: string;
  email: string | null;
  role_key: string | null;
  is_super_admin: boolean;
}): NonNullable<BrainIdentity["employee"]> {
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    role_key: row.role_key,
    is_super_admin: row.is_super_admin,
  };
}

export function can(identity: BrainIdentity, capability: Capability): boolean {
  return identity.capabilities.has(capability);
}

/**
 * Which of an assistant's tools this person may actually use.
 *
 * Filtering the tool LIST beats refusing a tool CALL. The model cannot invoke
 * what it was never shown, so someone without `client.money` gets an answer
 * that simply does not mention prices, rather than a refusal mid-sentence
 * that reads like a malfunction. It also stops the model burning a round trip
 * discovering it is not allowed.
 *
 * The route gates are still there underneath — a filtered list is a nudge,
 * a route check is a gate.
 *
 * 16.B.16.4: this was the FOURTH round trip on the pre-model path. When the
 * identity already carries the answer for THIS agent — resolved in the same
 * trip that resolved the person — it costs nothing. The signature is unchanged
 * so no caller has to know that, and a caller that resolved identity without
 * naming an agent still gets the query it always got.
 *
 * ── 16.B.12: A THIRD TERM, NOT A SECOND GATE (migration 0117) ───────────────
 *
 * `assistant_sources` held three rows and was read in exactly one place: the
 * admin page that RENDERS it as "What MIRA reads". Worse than unread — the
 * console stated an agent's reach as though it bounded the agent, while every
 * tool reached every connection.
 *
 * The item names the pattern to use and it is the one this function already
 * is. The intersection simply gains a term:
 *
 *     offered = assistant_tools(agent)
 *             ∩ {t : sources(t) ⊆ assistant_sources(agent)}
 *             ∩ {t : capability(t) ∈ capabilities(person)}
 *
 * The first two are per-AGENT and are computed by `assistant_permitted_tools()`
 * — one definition of the source rule, called BOTH by `resolve_access_context`
 * (so the precomputed set is already bounded, at no extra trip) and by the
 * fallback below (one trip for the one it replaces). Writing the rule into the
 * composite alone would leave this fallback unbounded; writing it into both
 * would be two implementations of one permission rule, which is the
 * `readFixtureDates()` failure pointed at the worst possible subject.
 *
 * The third term stays HERE, because the database function does not know who
 * is asking and 0113's split — the function reports, this file decides — is
 * what keeps the refusal order in one place.
 */
export async function allowedToolNames(
  supabase: SupabaseClient,
  assistantKey: string,
  identity: BrainIdentity
): Promise<ToolNameSet> {
  // Keyed on the agent, not merely on presence. A tool list resolved for one
  // agent and handed to another is a permission bug that reads like a feature.
  if (identity.tools && identity.tools.assistantKey === assistantKey) {
    // A copy: a caller that mutates the returned set must not be editing the
    // identity's own record of what this person may use.
    return asToolNameSet(identity.tools.names);
  }

  const { data, error } = await supabase.rpc("assistant_permitted_tools", {
    p_assistant_key: assistantKey,
  });

  if (error) {
    if (isMissingFunction(error)) {
      // The migrate-before-deploy window, and nothing else — the same one
      // `resolveIdentity` handles, for the same reason. Pointed this way the
      // cost of failing closed is not a refusal anybody would notice as a
      // permission problem: MIRA would be offered no tools at all and would
      // answer every question by saying she cannot look anything up.
      console.error(
        "[access] assistant_permitted_tools is absent — falling back to the pre-0117 " +
          "unbounded tool query. Apply supabase/migrations/0117_agent_sources.sql.",
        error
      );
      return allowedToolNamesLegacy(supabase, assistantKey, identity);
    }
    console.error("[access] could not read assistant_permitted_tools", error);
    return asToolNameSet([]);
  }

  const names = new Set<string>();
  for (const row of (data ?? []) as Array<{ tool_name: string; capability_key: Capability }>) {
    if (identity.capabilities.has(row.capability_key)) names.add(row.tool_name);
  }
  return asToolNameSet(names);
}

/**
 * The pre-0117 tool query, kept verbatim. ONE reader, and it is temporary.
 *
 * Reached only when `assistant_permitted_tools` is not in the database, which
 * is the deploy-before-migrate window. It applies the capability intersection
 * and NOT the source bound, which is exactly what ran yesterday.
 *
 * **Delete it, and the branch above, once 0117 has been live for a release** —
 * the same standing instruction as `resolveIdentityLegacy`, and for the same
 * reason: a compatibility shim with no expiry becomes a second implementation
 * nobody remembers is there. This one is worse than most, because the thing it
 * quietly does differently is enforce less.
 */
export async function allowedToolNamesLegacy(
  supabase: SupabaseClient,
  assistantKey: string,
  identity: BrainIdentity
): Promise<ToolNameSet> {
  const { data, error } = await supabase
    .from("assistant_tools")
    .select("tool_name, enabled, permissions(capability_key)")
    .eq("assistant_key", assistantKey);

  if (error || !data) {
    console.error("[access] could not read assistant_tools", error);
    return asToolNameSet([]);
  }

  const names = new Set<string>();
  for (const row of data as unknown as Array<{
    tool_name: string;
    enabled: boolean;
    permissions: { capability_key: Capability } | null;
  }>) {
    if (!row.enabled) continue; // disabled for everyone, from the console
    const cap = row.permissions?.capability_key;
    if (cap && identity.capabilities.has(cap)) names.add(row.tool_name);
  }
  return asToolNameSet(names);
}

/**
 * Record that someone used the Brain — last seen, and a running count.
 *
 * Fire-and-forget on purpose: this feeds the admin console's "who actually
 * uses this" view, and failing to update a counter must never be the reason
 * a question goes unanswered.
 */
export function touchEmployee(supabase: SupabaseClient, employeeId: string): void {
  void supabase
    .rpc("touch_employee", { p_employee_id: employeeId })
    .then(({ error }) => {
      if (error) console.error("[access] touch_employee failed", error);
    });
}
