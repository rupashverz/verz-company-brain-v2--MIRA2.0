import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Who MIRA hands a question to when it cannot answer it.
 *
 * Until now every refusal ended "ask Rupash" — correct for one person, wrong
 * for a company, and guaranteed to stop scaling the moment more than a handful
 * of people use MIRA. Rupash's routing is in `escalation_routes` (migration
 * 0054) rather than in the prompt, because people change roles and a hardcoded
 * name means a deploy to fix a misdirected escalation.
 */

export interface EscalationRoute {
  topic: string;
  name: string;
  larkOpenId: string | null;
  note: string | null;
}

/** Sorted by topic then priority, so the block reads in a stable order. */
export async function getEscalationRoutes(
  supabase: SupabaseClient,
  assistantKey: string
): Promise<EscalationRoute[]> {
  const { data, error } = await supabase
    .from("escalation_routes")
    .select("topic, priority, note, employees(full_name, lark_open_id)")
    .eq("assistant_key", assistantKey)
    .eq("active", true)
    .order("topic")
    .order("priority");

  // An escalation table that cannot be read must not stop an answer. MIRA
  // simply falls back to naming nobody, which is what it did before this
  // existed — a worse answer, not a failed one.
  if (error) {
    console.warn(`[escalation] could not load routes: ${error.message}`);
    return [];
  }

  return (data ?? []).map((r) => {
    const e = r.employees as unknown as { full_name?: string; lark_open_id?: string } | null;
    return {
      topic: r.topic,
      name: e?.full_name ?? "someone",
      larkOpenId: e?.lark_open_id ?? null,
      note: r.note,
    };
  });
}

const TOPIC_LABELS: Record<string, string> = {
  maintenance: "A maintenance or support question you cannot answer",
  renewal_maintenance: "Renewing a MAINTENANCE PLAN",
  renewal_service: "Renewing a DOMAIN, HOSTING, SSL or EMAIL service",
  risk: "Anything high-risk, sensitive, commercially significant, or that the agents cannot answer",
  default: "Anything else",
};

/**
 * The routing, as a block appended to the system prompt.
 *
 * IN THE PROMPT RATHER THAN A TOOL, deliberately. This is needed on a minority
 * of answers but must be known on all of them — a tool would cost a round trip
 * on every refusal, and a model that has to remember to look something up will
 * sometimes not. It is also small and stable, so it sits inside the cached
 * prefix and costs effectively nothing per question.
 *
 * The renewal split is by WHAT is renewing, not by who asked. MIRA can already
 * tell a maintenance plan from a service line, so it routes rather than naming
 * both and leaving the asker to work it out.
 */
export function escalationPromptBlock(routes: EscalationRoute[]): string {
  if (!routes.length) return "";

  const byTopic = new Map<string, EscalationRoute[]>();
  for (const r of routes) {
    if (!byTopic.has(r.topic)) byTopic.set(r.topic, []);
    byTopic.get(r.topic)!.push(r);
  }

  const lines: string[] = [
    "",
    "WHO TO HAND OVER TO — when you cannot answer, name the right person rather than saying \"ask Rupash\":",
  ];

  for (const [topic, people] of byTopic) {
    const label = TOPIC_LABELS[topic] ?? topic;
    const names = people.map((p) => p.name).join(", ");
    const note = people[0]?.note;
    lines.push(`- ${label} → ${names}${note ? ` (${note})` : ""}`);
  }

  lines.push(
    "",
    "Two rules about this list, and they are not the same rule:",
    "- Escalate on RISK even when you are confident. Anything sensitive, commercial, or high-consequence goes to the supervisor whether or not you know the answer.",
    "- Escalate on NOT KNOWING to the agents, not the supervisor. Being unsure is ordinary; it is not a reason to involve a manager.",
    "Name one person or team, not the whole list, and say why you are sending them there."
  );

  return lines.join("\n");
}
