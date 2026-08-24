import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Every sentence this system uses to refuse somebody, in one place.
 *
 * ── WHY (15.0.8) ────────────────────────────────────────────────────────────
 *
 * The same two states were worded three different ways depending on which door
 * the person came through:
 *
 *   suspended, via the API      "Your access to the Brain is currently
 *                                suspended. Ask Rupash if you think that's
 *                                wrong."
 *   suspended, via the web page "Your access to the Brain is currently
 *                                suspended."          <- no next step at all
 *   unknown, via the API        "I don't have you on the Verz staff list yet,
 *                                so I can't answer. Ask Rupash to add you."
 *   unknown, via the web page   "<email> isn't on the Verz staff list, so MIRA
 *                                can't answer here."
 *
 * Two people in the identical state, told different things — and one of them
 * told nothing about what to do next. That is the same defect as two callers
 * ranking one corpus differently, or two copies of "what date is correct": a
 * question gets a different answer depending on the door.
 *
 * ── WHY THIS IS CODE AND NOT A TABLE ────────────────────────────────────────
 *
 * Deliberate, and 15.0.8 says so explicitly. A refusal is the one output no
 * model produces and no administrator should be able to edit live: it is the
 * text a person sees at the moment the system tells them no, and it names who
 * to ask. Making it console-editable would put the security boundary's own
 * wording one typo away from being useless, with no review and no deploy.
 *
 * ── THE SUBJECT IS A PARAMETER, NOT A SECOND SENTENCE ───────────────────────
 *
 * The web page names the identity it actually checked — "aseem@… is not on the
 * staff list" — which matters when somebody is signed in as the wrong account,
 * and is the one thing worth keeping from the divergence. So it is an optional
 * `who`, producing the same sentence with a different subject, rather than a
 * second sentence maintained somewhere else.
 */

/**
 * Why a request was refused.
 *
 * `no_channel_access` USED TO BE HERE and was removed on 2026-08-21: it sat in
 * `AccessDecision.reason` from migration 0029 onward, was produced by nothing,
 * rendered by nothing, and switched on by nothing. A reason code no code path
 * can emit is the same shape as `client.money` gating nothing and
 * `laravel_client_id` named as a join key at 0% populated — a reader handles it
 * because the type says it exists.
 *
 * §16.0.5 makes channel access real. It adds the member back **in the same
 * commit as the code that produces it**, which is §13's rule and the whole
 * reason this one is gone rather than left "for later".
 */
export type RefusalReason =
  | "unknown_person"
  | "suspended"
  /**
   * 15.3.3. They work here, they are not suspended, and their ROLE does not
   * route to the agent they asked for. A third state, not a variant of the
   * other two — the fix is one setting on a role, and neither of the other
   * sentences would send anybody there.
   */
  | "agent_not_permitted"
  /**
   * 16.B.11 level 1. They work here, they are not suspended, and their role
   * may not address this AGENT'S DEPARTMENT at all — a fourth state, one
   * layer broader than `agent_not_permitted`. Checked first (see
   * `resolveIdentityFromContext`), so once a second department exists this is
   * what a Sales role gets for asking a Maintenance agent, rather than the
   * narrower, wrong-altitude "your role does not reach this one assistant".
   */
  | "department_not_permitted";

/** Refusals that are about WHERE, not WHO. Separate because they are. */
export type PlaceRefusal = "group_not_approved" | "dm_not_allowed";

/**
 * The sentence for a person-level refusal.
 *
 * @param who  How to name the subject. Pass the signed-in address when the
 *             point is *which identity was checked*; omit it in a chat, where
 *             the person already knows who they are.
 */
export function refusalMessage(
  reason: RefusalReason,
  who?: string | null,
  /**
   * The agent being refused FOR — 15.3.2. Defaults to MIRA's name because that
   * is what this sentence said before the parameter existed, and a default that
   * changes behaviour is a behaviour change wearing a refactor's clothes.
   *
   * It appears twice below, and the second is the one that matters: "the same
   * list controls MIRA in Lark" is a claim about which system a person's access
   * governs. Said about the wrong agent it sends them to the wrong
   * administrator for the wrong list.
   */
  agentName: string = "MIRA"
): string {
  const subject = who?.trim() ? `${who.trim()} is` : "You are";
  const agent = agentName.trim() || "the assistant";

  switch (reason) {
    case "unknown_person":
      // Names the fix and the person to ask. "You don't have access" would send
      // somebody who is simply not in the directory yet to the wrong place.
      return (
        `${subject} not on the Verz staff list, so ${agent} can't answer. ` +
        `Ask Rupash to add you — the same list controls ${agent} in Lark, so this is not a separate request.`
      );

    case "department_not_permitted":
      // A FOURTH sentence, one altitude above agent_not_permitted rather than
      // a variant of it. "Your role does not reach this assistant" is the
      // wrong fix here — the gap is not this one agent's grant, it is the
      // role's standing to ask the department at all, which is a different
      // console row (a capability, not an assistant grant).
      //
      // Names the agent, not the department: this function only ever receives
      // `agentName`, and "${agent}'s department" is accurate without a second
      // parameter threaded through resolve_access_context, BrainIdentity and
      // every call site for a sentence nobody triggers on real data today.
      return (
        `${subject} not set up to ask ${agent}'s department anything at all. Your role does not have that ` +
        `standing — ask Rupash to grant it, which is one capability on the role.`
      );

    case "agent_not_permitted":
      // Deliberately a THIRD sentence, not a variant of the other two.
      // "Not on the staff list" sends somebody to be added; "suspended" sends
      // them to ask why; this one is neither — they work here, they are not
      // suspended, and their ROLE does not route to this agent. That is an
      // administrator changing one row, and naming the agent is what makes the
      // request specific enough to act on.
      return (
        `${subject} not set up to use ${agent}. Your role does not reach this assistant — ` +
        `ask Rupash to grant it, which is one setting on the role.`
      );

    case "suspended":
      // Deliberately different from the above. Inactive means NOT HERE;
      // suspended means here and not allowed, and conflating them sends the
      // person to the wrong conversation.
      return (
        `${subject === "You are" ? "Your" : `${who!.trim()}'s`} access to the Brain is currently suspended. ` +
        `Ask Rupash if you think that is wrong.`
      );
  }
}

/** The sentence for a place-level refusal. */
export function placeRefusalMessage(reason: PlaceRefusal): string {
  switch (reason) {
    case "group_not_approved":
      return "I'm not set up to work in this group yet. Ask Rupash to approve it, then I'll answer here.";
    case "dm_not_allowed":
      return "I'm not set up for direct messages yet. Ask me in an approved group instead.";
  }
}


/**
 * Write a refusal to `access_refusals` (15.1.6, migration 0097).
 *
 * FIRE AND FORGET, AWAITED. Awaited because a floating promise after the
 * response has no guarantee of completing on a serverless platform — the same
 * reason `writeTrace` is awaited. It is one insert against a request that is
 * already being refused, so it costs nothing anyone will feel.
 *
 * NEVER THROWS. A logging failure must not convert a clean 403 into a 500: the
 * caller would then see an outage where the truth is "you are not allowed", and
 * those are exactly the two things the refusals screen exists to tell apart.
 */
export async function recordRefusal(
  supabase: SupabaseClient,
  row: {
    channel: string;
    reason: string;
    employeeId?: string | null;
    identityHint?: string | null;
    question?: string | null;
    detail?: string | null;
  }
): Promise<void> {
  try {
    const { error } = await supabase.from("access_refusals").insert({
      channel: row.channel,
      reason: row.reason,
      employee_id: row.employeeId ?? null,
      identity_hint: row.identityHint ?? null,
      question: row.question ?? null,
      detail: row.detail ?? null,
    });
    if (error) console.warn("[refusals] could not record:", error);
  } catch (err) {
    console.warn("[refusals] could not record:", String(err));
  }
}
