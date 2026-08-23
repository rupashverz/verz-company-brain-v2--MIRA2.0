import type { SupabaseClient } from "@supabase/supabase-js";
import { refreshSettings, settingOrEnv } from "../settings";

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
 */

/** Capability keys, mirroring the `capabilities` table. */
export type Capability =
  | "client.records"
  | "client.money"
  | "renewals"
  | "tickets"
  | "portfolio"
  | "knowledge"
  | "admin";

export interface BrainIdentity {
  /** The resolved person, or null when nobody could be matched. */
  employee: {
    id: string;
    full_name: string;
    email: string | null;
    role_key: string | null;
    is_super_admin: boolean;
  } | null;
  capabilities: Set<Capability>;
  /** n8n, Dify and the scheduled jobs — machines, not people. */
  isServiceCaller: boolean;
  /** May this caller use the Brain at all? */
  allowed: boolean;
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
  reason?: "unknown_person" | "suspended" | "agent_not_permitted";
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

const ALL_CAPABILITIES: Capability[] = [
  "client.records",
  "client.money",
  "renewals",
  "tickets",
  "portfolio",
  "knowledge",
  "admin",
];

export async function resolveIdentity(
  supabase: SupabaseClient,
  opts: {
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
): Promise<BrainIdentity> {
  // Load the policy settings before anything reads them (0061). Cached for 30
  // seconds, so this is a database round trip at most twice a minute rather
  // than once per question, and a failure keeps the previous values instead of
  // falling back to the permissive default.
  await refreshSettings();

  // Machine callers are exempt — but ONLY when there is genuinely no person
  // behind the request.
  //
  // THIS CONDITION USED TO BE `if (opts.isServiceCaller)` ALONE, AND THAT
  // DEFEATED THE WHOLE FEATURE. The Lark webhook is trusted infrastructure, so
  // it authenticates with the service token; it also passes the asker's
  // open_id. Exempting on the token alone meant every question from Lark —
  // the channel this was built for — skipped the whitelist entirely. Switching
  // BRAIN_ACCESS_MODE to whitelist would have changed nothing, while looking
  // like it had.
  //
  // The distinction is what the token actually attests. It says "this request
  // came from our own infrastructure", not "this request is on nobody's
  // behalf". When a trusted caller names a person, it is asking ON BEHALF of
  // that person, and the person is who the whitelist is about.
  //
  // So: no identity hint means a genuine machine request — n8n's scheduled
  // digest, Dify, the eval suite — and those stay exempt, because running them
  // through a staff whitelist would break the ticket-briefing workflow the day
  // it is switched on, for a check never meant to apply to them.
  const namesAPerson = Boolean(opts.larkOpenId || opts.email);
  if (opts.isServiceCaller && !namesAPerson) {
    return {
      employee: null,
      capabilities: new Set(ALL_CAPABILITIES),
      isServiceCaller: true,
      allowed: true,
    };
  }

  let employee: BrainIdentity["employee"] = null;

  // Lark first: an open_id is exact, where an email can be absent or shared.
  if (opts.larkOpenId) {
    const { data } = await supabase
      .from("employees")
      .select("id, full_name, email, role_key, is_super_admin, active")
      .eq("lark_open_id", opts.larkOpenId)
      .maybeSingle();
    if (data?.active) employee = data;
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
      if (data?.active) employee = data;
    }
  }

  if (!employee) {
    // In allow_all this is v1's behaviour: unknown people get through with
    // everything. In whitelist mode it is the whole point of the feature.
    const permissive = accessMode() === "allow_all";
    return {
      employee: null,
      capabilities: new Set(permissive ? ALL_CAPABILITIES : []),
      isServiceCaller: false,
      allowed: permissive,
      reason: permissive ? undefined : "unknown_person",
    };
  }

  // 15.3.3. Two questions, ONE round trip's worth of latency.
  //
  // `role_assistants` has held 8 rows since 0029 and gated nothing: every
  // reader was an admin screen, so the table said which roles reach which
  // agents, the console let somebody toggle it, and the request path never
  // looked. Same object as `client.money` gating nothing and the three unread
  // `channels.config` keys.
  //
  // Run CONCURRENTLY rather than folded into `employee_capabilities`, and both
  // halves of that are deliberate. Concurrent, because 16.B.16 measured a
  // production round trip at 301ms and the pre-model path already makes four —
  // a fifth in series is 301ms on every question, a fifth in parallel is
  // roughly free. Not folded, because "your role does not reach this agent"
  // arriving as "you have no capabilities" would be reported as `suspended`,
  // and somebody would spend an afternoon looking for a suspension nobody set.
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
    // Fail CLOSED on a resolver error. An access check that silently returns
    // "everything" when the database hiccups is worse than one that refuses:
    // the refusal is visible and gets fixed, the silent grant is not.
    console.error("[access] employee_capabilities failed", error);
    return {
      employee,
      capabilities: new Set(),
      isServiceCaller: false,
      allowed: false,
      reason: "suspended",
    };
  }

  const capabilities = new Set<Capability>(
    ((rows ?? []) as { capability_key: Capability }[]).map((r) => r.capability_key)
  );

  // 15.3.3. Checked AFTER the capability error branch above and BEFORE the
  // empty-capabilities branch below, and that ordering is load-bearing.
  //
  // A suspended person's role reaches no agent, so without this ordering they
  // would be told "your role does not reach this agent" — technically true and
  // useless. Suspension is the more actionable answer and keeps priority.
  // Measured before switching this on: the ONLY role with no grant is
  // `suspended`, whose five holders the whitelist already refuses, so this
  // refuses nobody new today.
  //
  // Fails CLOSED on a resolver error, for the reason given above: a refusal is
  // visible and gets fixed; a silent grant is not.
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
    // Someone with a role but no capabilities is suspended, and saying so
    // beats "you have no permissions", which reads like a bug.
    allowed: capabilities.size > 0,
    reason: capabilities.size > 0 ? undefined : "suspended",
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
 */
export async function allowedToolNames(
  supabase: SupabaseClient,
  assistantKey: string,
  identity: BrainIdentity
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from("assistant_tools")
    .select("tool_name, enabled, permissions(capability_key)")
    .eq("assistant_key", assistantKey);

  if (error || !data) {
    console.error("[access] could not read assistant_tools", error);
    return new Set();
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
  return names;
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
