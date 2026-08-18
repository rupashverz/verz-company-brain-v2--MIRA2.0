import { supabaseService } from "./supabase";

/**
 * Rendering an outbound message. Roadmap §2.12.5, migration 0063.
 *
 * SUBSTITUTION IS DELIBERATELY DUMB: `{{name}}` is replaced by the value under
 * `name` and nothing else happens. No expressions, no conditionals, no loops,
 * no partials. A template language is a language, and one stored in a database
 * and rendered on a server is a way to run something nobody reviewed. Anything
 * that needs a decision — which clients are expiring, whether to mention cost —
 * is made in code and arrives here as a finished string.
 *
 * NOTHING MODEL-GENERATED IS EVER PASSED IN as a variable. The values come from
 * the caller's own arithmetic. That rule is what stops a template becoming a
 * route for the Brain to say something nobody wrote, and it is the same reason
 * MIRA's refusals stay hardcoded rather than moving into this table.
 *
 * A MISSING VARIABLE IS LEFT VISIBLE rather than blanked. `{{cost}}` arriving
 * in a Lark message is ugly and obvious; an empty space where a number should
 * be is neither, and reads as "nothing was spent".
 */
export interface RenderedMessage {
  key: string;
  channel: string;
  subject: string | null;
  body: string;
  /** Names the template used that the caller did not supply. */
  missing: string[];
  enabled: boolean;
}

export function fillTemplate(body: string, values: Record<string, string | number>) {
  const missing: string[] = [];
  const filled = body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (whole, name: string) => {
    const key = name.toLowerCase();
    if (!(key in values)) {
      missing.push(key);
      return whole;
    }
    return String(values[key]);
  });
  return { filled, missing: [...new Set(missing)] };
}

/**
 * Load and fill one template.
 *
 * Returns null when the template does not exist, rather than throwing or
 * inventing a fallback string: a caller that silently sends made-up wording
 * because a row was renamed is worse than one that sends nothing and says so.
 */
export async function renderTemplate(
  key: string,
  values: Record<string, string | number>
): Promise<RenderedMessage | null> {
  const { data, error } = await supabaseService()
    .from("message_templates")
    .select("key, channel, subject, body, enabled")
    .eq("key", key)
    .maybeSingle();

  if (error) {
    console.error("[templates] could not load", key, error.message);
    return null;
  }
  if (!data) return null;

  const { filled, missing } = fillTemplate(data.body, values);
  const subject = data.subject ? fillTemplate(data.subject, values).filled : null;

  if (missing.length) {
    // Loud, because the message still goes out with the placeholder in it and
    // somebody should find out from a log rather than from a colleague.
    console.error(`[templates] ${key} is missing values for: ${missing.join(", ")}`);
  }

  return {
    key: data.key,
    channel: data.channel,
    subject,
    body: filled,
    missing,
    enabled: data.enabled,
  };
}
