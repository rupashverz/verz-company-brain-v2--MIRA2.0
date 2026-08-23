import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Which door a request came through, resolved from the `channels` table.
 *
 * ── WHY THIS EXISTS (15.2.1) ────────────────────────────────────────────────
 *
 * `/api/brain/ask` took the channel as `body.channel ?? "api"` — a
 * caller-supplied string with a fallback, never compared to anything. So:
 *
 *   * a typo produced a new channel silently. `"lark "` with a trailing space
 *     is a different string and nothing objected; it would simply never match
 *     any screen's filter again.
 *   * `channels.status` was a control the console offered and nothing read.
 *     Pausing a channel changed nothing — the same shape as
 *     `model_providers.status` before 16.0.4, and `client.money` before 0046.
 *   * `assistants.status` likewise: an assistant could be `paused` or
 *     `retired` and still answer every question.
 *
 * ── THE REASONS ARE DISTINCT ON PURPOSE ─────────────────────────────────────
 *
 * §15.0.8 deleted `no_channel_access` from `AccessDecision.reason` because
 * nothing produced it, leaving a note that §16.0.5 would "add the member back
 * in the same commit as the code that produces it". This is that commit — and
 * it comes back as FOUR reasons rather than one, because the item asks for
 * distinct ones and because they need different actions:
 *
 *   channel_unknown     the door is not registered. A bug or a typo, and the
 *                       fix is a row, not a permission.
 *   channel_paused      somebody switched this door off. Deliberate; the fix
 *                       is to switch it back on.
 *   assistant_paused    the agent is off everywhere, not just here. Fixing
 *                       the channel would not help.
 *   assistant_retired   the agent is gone. Nothing to switch back on.
 *
 * One `no_channel_access` would have told an operator none of that. "Access
 * denied" for a typo sends somebody hunting a permission that was never the
 * problem.
 *
 * ── FAILS CLOSED, WITH ONE DELIBERATE EXCEPTION ─────────────────────────────
 *
 * An unresolvable channel refuses. The exception is a database ERROR, which is
 * not the same as a channel being absent: the whole point of the check is to
 * enforce a decision somebody made, and a lookup that could not run has not
 * discovered a decision — it has failed. Refusing every question because the
 * channels table is briefly unreachable would turn a read blip into an outage,
 * so an error is logged and allowed through. That is the opposite of
 * `access.ts`, where a resolver error DENIES, and the difference is what is at
 * stake: there, a wrong answer leaks somebody's contract value; here, it serves
 * a question through a door that is almost certainly fine.
 */

export type ChannelKind = "lark" | "web" | "api";

export const CHANNEL_KINDS: ChannelKind[] = ["lark", "web", "api"];

/**
 * Old spellings of our own kinds.
 *
 * `web_ui` is what `chat.tsx` has always sent. When 15.2.1 replaced a mapping
 * ternary with strict validation it stopped being accepted, and **every
 * question from the web console returned 400 for about two hours** until this
 * landed.
 *
 * An ALIAS rather than a loosened check. What is and is not accepted, TESTED
 * against production rather than described:
 *
 *     slack, teams, web_v2, ""   refused, 400
 *     web_ui                     accepted, mapped to web
 *     "lark " (trailing space)   accepted, TRIMMED to lark
 *
 * That last one is deliberate, and an earlier version of this comment claimed
 * the opposite. **Whitespace is trimmed on purpose**: `BRAIN_ACCESS_MODE` once
 * sat at `"whitelist\r"` because PowerShell appends a carriage return when it
 * pipes, `"whitelist\r" === "whitelist"` is false, and access control was
 * switched off while every listing showed it on. A channel kind arriving with
 * stray whitespace from a config file or a shell is that hazard again, and
 * refusing it would be the same mistake aimed at a different value.
 *
 * The strictness that matters is that an UNKNOWN kind is refused, so a new door
 * cannot appear by typo and become a channel nobody can filter for. What was
 * wrong was treating one of our own historical spellings as a typo.
 *
 * Temporary by intent. `chat.tsx` now sends `web`; this exists so that a
 * browser tab loaded before that deploy keeps working, and can go once no
 * `web_ui` has been seen for a release.
 */
const KIND_ALIASES: Record<string, ChannelKind> = {
  web_ui: "web",
};

/** The kind a caller meant, or null if it is not one of ours. */
export function normaliseKind(raw: string | null | undefined): ChannelKind | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if ((CHANNEL_KINDS as string[]).includes(v)) return v as ChannelKind;
  return KIND_ALIASES[v] ?? null;
}

export type ChannelRefusal =
  | "channel_unknown"
  | "channel_paused"
  | "assistant_paused"
  | "assistant_retired";

export interface ResolvedChannel {
  key: string;
  kind: ChannelKind;
  name: string;
  config: Record<string, unknown>;
}

export type ChannelResolution =
  | { ok: true; channel: ResolvedChannel }
  | { ok: false; reason: ChannelRefusal; detail: string };

/** The sentence an asker sees. Operator specifics stay in `detail`. */
export function channelRefusalMessage(reason: ChannelRefusal, assistantName = "MIRA"): string {
  switch (reason) {
    case "channel_unknown":
      // Deliberately not "you don't have access" — nobody's permissions are
      // involved, and sending someone to ask for access wastes their time and
      // Rupash's.
      return (
        `${assistantName} is not set up to answer here yet. ` +
        `This is a configuration gap rather than a permission — worth telling Rupash.`
      );
    case "channel_paused":
      return `${assistantName} has been switched off for this channel. Rupash can turn it back on.`;
    case "assistant_paused":
      return `${assistantName} is paused everywhere at the moment, not just here. Rupash can resume it.`;
    case "assistant_retired":
      return `${assistantName} has been retired and is no longer answering.`;
  }
}

/**
 * Resolve the channel for an assistant and a kind.
 *
 * `kind` comes from the ENTRY POINT — the Lark webhook knows it is Lark — and
 * not from a ternary over the request body. 15.2.1 asks for that specifically:
 * a value derived from what the caller happened to send is a value the caller
 * controls.
 */
export async function resolveChannel(
  supabase: SupabaseClient,
  assistantKey: string,
  kind: ChannelKind
): Promise<ChannelResolution> {
  const { data, error } = await supabase
    .from("channels")
    .select("key, kind, name, status, config, assistants(status)")
    .eq("assistant_key", assistantKey)
    .eq("kind", kind)
    .maybeSingle();

  if (error) {
    // See the header: a failed lookup has not discovered a decision. Logged
    // loudly, allowed through, because a read blip must not become an outage.
    console.error(`[channels] lookup failed for ${assistantKey}/${kind}, allowing through`, error);
    return {
      ok: true,
      channel: { key: `${assistantKey}-${kind}`, kind, name: assistantKey, config: {} },
    };
  }

  if (!data) {
    return {
      ok: false,
      reason: "channel_unknown",
      detail: `no channels row for assistant "${assistantKey}" kind "${kind}"`,
    };
  }

  // The embedded assistant, which PostgREST returns as an object or an array
  // depending on how it reads the relationship. Handled both ways rather than
  // assumed: guessing the shape is how every trace once said "0 tickets" for
  // clients that had them.
  const embedded = (data as { assistants?: unknown }).assistants;
  const assistantStatus =
    (Array.isArray(embedded) ? (embedded[0] as { status?: string })?.status : (embedded as { status?: string })?.status) ??
    "active";

  if (assistantStatus === "retired") {
    return { ok: false, reason: "assistant_retired", detail: `assistant ${assistantKey} is retired` };
  }
  if (assistantStatus === "paused") {
    return { ok: false, reason: "assistant_paused", detail: `assistant ${assistantKey} is paused` };
  }
  if (data.status !== "active") {
    return {
      ok: false,
      reason: "channel_paused",
      detail: `channel ${data.key} is ${data.status}`,
    };
  }

  return {
    ok: true,
    channel: {
      key: data.key as string,
      kind: data.kind as ChannelKind,
      name: data.name as string,
      config: (data.config ?? {}) as Record<string, unknown>,
    },
  };
}


/**
 * The three keys seeded on `mira-lark` in 0029, given readers in 15.2.2.
 *
 * Every one of them was hardcoded in the webhook, hundreds of lines apart,
 * while the config row said otherwise and nothing compared the two. The rule
 * adopted with this change: **a key enters config only in the change that adds
 * its reader** — §13 for configuration rather than for columns.
 */
export interface LarkChannelConfig {
  /**
   * Who may DM the assistant.
   *
   *   super_admin_only  the open_ids of active super admins, resolved from
   *                     `employees` — self-maintaining
   *   allowlist         MIRA_DM_ALLOWED_OPEN_IDS, hand-maintained
   *   open              anyone in the tenant
   */
  dmPolicy: "super_admin_only" | "allowlist" | "open";
  /** Reply in a thread. Only ever meaningful in a group; see the reader. */
  replyInThread: boolean;
  /** Post "on it" before the 20-40 second wait. */
  acknowledgeReceipt: boolean;
}

/**
 * Read the three keys, with the pre-15.2.2 behaviour as the default.
 *
 * DEFAULTS ARE THE OLD HARDCODED VALUES, not the "safest" ones. A channel row
 * with no config must behave exactly as it did yesterday, or this change is a
 * behaviour change wearing a refactor's clothes. `allowlist` is the default
 * policy because the env var is what governed before.
 */
export function larkChannelConfig(config: Record<string, unknown>): LarkChannelConfig {
  const policy = config.dm_policy;
  return {
    dmPolicy:
      policy === "super_admin_only" || policy === "open" || policy === "allowlist"
        ? policy
        : "allowlist",
    replyInThread: config.reply_in_thread !== false,
    acknowledgeReceipt: config.acknowledge_receipt !== false,
  };
}

/**
 * The open_ids a `super_admin_only` DM policy permits.
 *
 * Resolved from `employees` rather than typed into a setting. A Lark open_id
 * is scoped PER APP, so a hand-maintained list stops matching the moment the
 * app changes — which happened here: the id on file from lark-cli's app matched
 * nobody under MIRA, and the same class of drift is why `eval:mention-gate`
 * began failing when the tenant moved to MIRA 2.0.
 *
 * ACTIVE ONLY. Someone deactivated is "not here" — the resolver already refuses
 * them everywhere else, and a DM policy that still admitted them would be the
 * one door that disagreed.
 */
export async function superAdminOpenIds(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase
    .from("employees")
    .select("lark_open_id")
    .eq("is_super_admin", true)
    .eq("active", true)
    .not("lark_open_id", "is", null);

  if (error) {
    // Fails CLOSED, unlike `resolveChannel`. The difference is what is at
    // stake: there, refusing costs a question through a door that is almost
    // certainly fine; here, returning "everyone" on a lookup failure would open
    // private DMs to the whole tenant. An empty list refuses every DM, which is
    // loud and safe.
    console.error("[channels] could not resolve super admins, refusing all DMs", error);
    return [];
  }
  return (data ?? []).map((r) => r.lark_open_id as string).filter(Boolean);
}
