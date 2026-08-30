import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSISTANT_NAME, ASSISTANT_EXPANSION } from "@/lib/assistant-name";

/**
 * Guards against a runaway loop, and against a surprise invoice.
 *
 * These are two different problems and they get two different answers, which
 * is the whole design.
 *
 * A RATE LIMIT is a loop detector. Nobody types sixty questions in an hour, so
 * tripping it means something is retrying — a webhook that never got its 200,
 * an n8n workflow with a bad condition, a script in a `while`. Refusing is
 * obviously right: the requests are not real.
 *
 * A SPEND CAP is a business decision. What should happen at the cap depends on
 * whether Verz would rather over-spend or under-serve, and nobody has decided.
 * So it defaults to `alert` — logged loudly, question still answered — and can
 * be flipped to `refuse` in one edit. A cap that silently switches MIRA off
 * mid-morning, with nobody having agreed to it, is worse than a bill.
 *
 * SERVICE CALLERS ARE EXEMPT FROM THE RATE LIMIT, NOT THE SPEND CAP. The eval
 * suite fires twenty-five questions in a few minutes and would trip a
 * per-person limit designed for humans; but a service caller in a loop is
 * exactly the runaway this exists for, so the spend side still applies to them.
 */

export interface LimitVerdict {
  allowed: boolean;
  /** Shown to the asker. Written to be actionable, not just a refusal. */
  message?: string;
  /** Logged regardless of whether the request was allowed. */
  warning?: string;
  /**
   * WHICH refusal this is, when `allowed` is false (15.1.6).
   *
   * Added because the ask route hardcoded `rate_limited` for both branches —
   * it had a message and nothing machine-readable to key on — so a spend-cap
   * refusal was reported as a rate limit everywhere. They need opposite
   * responses: raise the budget, or find the retry loop hammering the API.
   */
  reason?: "rate_limited" | "spend_capped" | "spend_unknown" | "limits_unknown";
}

const HOUR_MS = 60 * 60 * 1000;

export async function checkLimits(
  supabase: SupabaseClient,
  opts: {
    assistantKey: string;
    employeeId: string | null;
    isServiceCaller: boolean;
    /** Super admins are never rate-limited — locking out the administrator is the one failure this must not have. */
    isSuperAdmin: boolean;
  }
): Promise<LimitVerdict> {
  const { data: assistant, error: assistantError } = await supabase
    .from("assistants")
    .select("rate_limit_per_hour, spend_cap_usd, spend_cap_action")
    .eq("key", opts.assistantKey)
    .maybeSingle();

  // AN ERROR AND AN ABSENT ROW ARE DIFFERENT, and only one of them is safe to
  // wave through. A missing row means no limits are configured; a failed read
  // means the limits are unknown, and treating unknown as "none" is how a cap
  // stops applying without anyone being told. Logged either way.
  if (assistantError) {
    console.error("[limits] could not read the assistant's limits", assistantError.message);
    return {
      allowed: false,
      reason: "limits_unknown",
      message:
        `${ASSISTANT_NAME} cannot check its own limits right now, so it is holding off. ` +
        `This usually clears on its own.`,
      warning: `limits: could not be read (${assistantError.message})`,
    };
  }

  // No assistant row means something is badly wrong elsewhere; it is not a
  // reason to start refusing questions.
  if (!assistant) return { allowed: true };

  // ---- Rate limit -----------------------------------------------------------
  if (!opts.isServiceCaller && !opts.isSuperAdmin && opts.employeeId) {
    const since = new Date(Date.now() - HOUR_MS).toISOString();
    const { count } = await supabase
      .from("ai_conversations")
      .select("id", { count: "exact", head: true })
      .eq("requested_by_employee_id", opts.employeeId)
      .gte("created_at", since);

    const limit = assistant.rate_limit_per_hour ?? 60;
    if ((count ?? 0) >= limit) {
      return {
        allowed: false,
        reason: "rate_limited",
        message:
          `That's ${count} questions in the last hour, which is past the limit of ${limit}. ` +
          `If you're not doing this deliberately, something is probably retrying — worth telling Rupash. ` +
          `Otherwise it resets on a rolling hour.`,
        warning: `rate limit: employee ${opts.employeeId} at ${count}/${limit} per hour`,
      };
    }
  }

  // ---- Spend cap ------------------------------------------------------------
  if (assistant.spend_cap_usd != null) {
    // Midnight Singapore, not UTC. "Today's spend" resetting at 08:00 local is
    // the same class of bug as the expiry dates in migration 0025.
    const sgNow = new Date(Date.now() + 8 * HOUR_MS);
    const startOfDaySg = new Date(
      Date.UTC(sgNow.getUTCFullYear(), sgNow.getUTCMonth(), sgNow.getUTCDate()) - 8 * HOUR_MS
    ).toISOString();

    // ── TWO WAYS THIS FAILED OPEN, BOTH FIXED (2026-08-29, roadmap 13.6) ────
    //
    // 1. THE ERROR WAS SWALLOWED. `const { data: today } = await …` with no
    //    `error` check: a failed query returns null, `spent` computes to 0,
    //    `spent >= cap` is false, and **the cap silently stops capping while
    //    every response still looks successful.** That is the exact shape
    //    CLAUDE.md records costing four bugs in one day, landing on the one
    //    control whose whole job is to stop money leaving.
    //
    // 2. IT WAS A PLAIN `.select()`, so PostgREST capped it at 1,000 ROWS with
    //    no error and no warning. Under a thousand priced turns a day it is
    //    exactly right — the busiest day so far is 210 — and it under-counts
    //    precisely in the runaway the cap EXISTS for. A loop billing
    //    thousands of turns would be summed from the first thousand and the
    //    cap would never fire.
    //
    //    (Measured while writing this, and the measurement hit the same trap:
    //    the query counting per-day volume returned exactly 1000 rows.)
    //
    // Paginated, and it FAILS CLOSED. Refusing on an unreadable spend table is
    // severe, but the alternative is unlimited spend on a database blip, and
    // this is the direction every other decision in this system fails.
    const PAGE = 1000;
    let spent = 0;
    for (let from = 0; ; from += PAGE) {
      const { data: page, error } = await supabase
        .from("ai_conversations")
        .select("cost_usd")
        .gte("created_at", startOfDaySg)
        .not("cost_usd", "is", null)
        .order("created_at")
        .range(from, from + PAGE - 1);

      if (error) {
        console.error("[limits] could not read today's spend — refusing rather than spending blind", error.message);
        return {
          allowed: false,
          reason: "spend_unknown",
          message:
            `${ASSISTANT_NAME} cannot check today's spending limit right now, so it is holding off. ` +
            `This usually clears on its own; if it does not, Rupash can look at the admin console.`,
          warning: `spend cap: could not be read (${error.message})`,
        };
      }

      spent += (page ?? []).reduce((a, r) => a + Number(r.cost_usd ?? 0), 0);
      if (!page || page.length < PAGE) break;
    }
    const cap = Number(assistant.spend_cap_usd);

    if (spent >= cap) {
      const detail = `spend cap: $${spent.toFixed(2)} of $${cap.toFixed(2)} today (Singapore)`;
      if (assistant.spend_cap_action === "refuse") {
        return {
          allowed: false,
          reason: "spend_capped",
          message:
            `${ASSISTANT_NAME} has reached today's spending limit of ${cap.toFixed(2)}. ` +
            `It will start answering again after midnight, or Rupash can raise the limit in the admin console.`,
          warning: detail,
        };
      }
      // 'alert': answer anyway, but say so where somebody will see it.
      return { allowed: true, warning: `${detail} — answering anyway because spend_cap_action is 'alert'` };
    }
  }

  return { allowed: true };
}
