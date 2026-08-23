import type { SupabaseClient } from "@supabase/supabase-js";
import { SYSTEM_PROMPT } from "./reasoner";
import { MIRA_INTRODUCTION } from "./introduction";
import { promptDigest, promptVerdict, type PromptVerdict } from "./prompt-digest";
import { floorPrompt, floorIntroduction } from "./assistant-floor";

/**
 * What an assistant currently says, and where that came from.
 *
 * THE BUILT-IN IS THE FLOOR, NOT THE STARTING POINT.
 *
 * `assistants.system_prompt` overrides the TypeScript constant when it holds a
 * value, and the constant applies when it is NULL. That ordering is the whole
 * design, and it is deliberately not "migrate the constant into the table and
 * delete it":
 *
 *   - Reverting is setting a column to NULL, not restoring from a backup or
 *     remembering what the text used to say.
 *   - A truncated paste, an empty textarea or a bad migration cannot leave the
 *     assistant with no prompt at all — it falls back to something known to
 *     work.
 *   - The constant stays reviewable in git, where prompt changes have always
 *     been visible. The database becomes the override channel for wording, not
 *     the only copy of it.
 *
 * `source` is returned so the console can say which one is live. An editor that
 * shows the effective text without saying whether it is the built-in or an
 * override invites someone to "change" a prompt by retyping what it already
 * says, then wonder why nothing happened.
 */
export interface AssistantConfig {
  systemPrompt: string;
  introduction: string;
  promptSource: "database" | "built-in";
  introductionSource: "database" | "built-in";
}

/**
 * THE AGENT THE BUILT-IN CONSTANTS ARE ABOUT (15.3.2).
 *
 * `SYSTEM_PROMPT` and `MIRA_INTRODUCTION` are not generic defaults. They name
 * MIRA, describe her remit, and speak in her voice. Until this constant existed
 * they were handed to ANY key with a null config row, so the second agent Verz
 * ever creates — a sales agent, a web agent — would have introduced itself as
 * MIRA and answered under her instructions, on a row an administrator had left
 * blank because blank is the documented way to say "use the default".
 *
 * That is the failure this file's own header invites: it argues, correctly, that
 * the built-in is a floor so a truncated paste cannot leave an assistant with no
 * prompt at all. The argument holds; it just silently assumed one agent.
 *
 * One literal, in one place, declaring what is true — rather than fifteen copies
 * assuming it. When MIRA's constants stop being MIRA's, this is the line that
 * changes.
 */
export const BUILT_IN_ASSISTANT_KEY = "mira";

export { floorPrompt, floorIntroduction };

/** Whitespace-only is not an override — it is an empty textarea that got saved. */
function storedOrBuiltIn(stored: string | null | undefined, fallback: string) {
  const trimmed = (stored ?? "").trim();
  return trimmed
    ? { value: stored as string, source: "database" as const }
    : { value: fallback, source: "built-in" as const };
}

export async function getAssistantConfig(
  supabase: SupabaseClient,
  assistantKey: string
): Promise<AssistantConfig> {
  const { data, error } = await supabase
    .from("assistants")
    .select("system_prompt, introduction, name, description")
    .eq("key", assistantKey)
    .maybeSingle();

  // A database problem must never leave the assistant mute or unprompted. The
  // built-in is a correct answer to "what should it say", not a degraded one.
  if (error) console.error(`[assistant-config] falling back to built-ins for ${assistantKey}`, error);

  // 15.3.2. WHICH floor, not merely whether to use one.
  //
  // MIRA's key gets MIRA's constants — behaviour-preserving, which is the rule
  // adopted with 15.2.2: wire a fallback to what the code did YESTERDAY, never
  // to what seems safest. Any OTHER key gets a floor built from its own name and
  // description, because handing it SYSTEM_PROMPT would have it answer as MIRA on
  // a row somebody left blank on purpose.
  //
  // The error branch above is the case worth thinking about: when the read fails
  // there is no name to build a floor from, so a non-default agent falls back to a
  // floor naming nobody rather than to MIRA's identity. Vague and honest beats
  // fluent and wrong about who is speaking.
  const isBuiltInAgent = assistantKey === BUILT_IN_ASSISTANT_KEY;
  const promptFloor = isBuiltInAgent
    ? SYSTEM_PROMPT
    : floorPrompt(data?.name ?? "", data?.description ?? null);
  const introFloor = isBuiltInAgent
    ? MIRA_INTRODUCTION
    : floorIntroduction(data?.name ?? "", data?.description ?? null);

  const prompt = storedOrBuiltIn(data?.system_prompt, promptFloor);
  const intro = storedOrBuiltIn(data?.introduction, introFloor);

  return {
    systemPrompt: prompt.value,
    introduction: intro.value,
    promptSource: prompt.source,
    introductionSource: intro.source,
  };
}

/**
 * The prompt as it was at a particular saved version.
 *
 * Exists so the eval suite can test a prompt BEFORE it is judged in production
 * by 126 people. Returns null when the id does not belong to this assistant, so
 * a caller cannot borrow another assistant's prompt by guessing a uuid.
 *
 * Takes an id rather than prompt text on purpose, and every caller of this must
 * keep it that way: accepting text would turn `/api/brain/ask` into an endpoint
 * that runs a caller-supplied system prompt, which is prompt injection with a
 * shared token as the only gate. An id can only ever name a prompt an
 * authenticated admin already wrote. See migration 0050.
 *
 * A version whose `system_prompt` is NULL is not an error — it is the save that
 * reverted to the built-in, and testing that is a legitimate thing to want.
 */
export async function getPromptVersion(
  supabase: SupabaseClient,
  assistantKey: string,
  versionId: string
): Promise<{ systemPrompt: string; source: "version"; digest: string } | null> {
  const { data, error } = await supabase
    .from("assistant_prompt_versions")
    .select("system_prompt")
    .eq("id", versionId)
    .eq("assistant_key", assistantKey)
    .maybeSingle();

  if (error || !data) return null;
  const systemPrompt = storedOrBuiltIn(data.system_prompt, SYSTEM_PROMPT).value;
  // `digest` is returned so the caller that RECORDS a verdict can store what it
  // tested, rather than the verdict being a claim about nothing. Computed from
  // the same resolution the caller is about to run, in the same call, so there
  // is no window in which the two could disagree. See 0103.
  return { systemPrompt, source: "version", digest: promptDigest(systemPrompt) };
}

/**
 * The digest of what a version resolves to RIGHT NOW.
 *
 * The one place the built-in constant meets the digest function: `reasoner.ts`
 * is not raw-node loadable, so `prompt-digest.ts` deliberately knows nothing
 * about `SYSTEM_PROMPT` and everything above this line is what supplies it.
 *
 * Takes the row's stored value rather than a resolved string so it cannot be
 * called with the wrong fallback — `storedOrBuiltIn` is the same function the
 * request path uses, and "effective" has to mean exactly what the request path
 * would send or the comparison is measuring a different prompt from the one
 * that answers questions.
 */
export function effectivePromptDigest(storedPrompt: string | null | undefined): string {
  return promptDigest(storedOrBuiltIn(storedPrompt, SYSTEM_PROMPT).value);
}

/**
 * A version's verdict, checked against the prompt that would run today.
 *
 * THE READER THAT MAKES 0103's COLUMN WORTH ADDING (§13). A digest column that
 * nothing compares is `client.money` again: a control that looks like it is
 * doing something. The rules — including the fail direction when a row carries
 * no digest, which is both rows today — live in `prompt-digest.ts` beside the
 * type they produce, so the console and `npm run prompts` cannot drift into
 * describing the same row differently.
 */
export function promptVersionVerdict(row: {
  system_prompt: string | null;
  eval_status: string | null;
  eval_prompt_digest: string | null;
}): PromptVerdict {
  return promptVerdict({
    evalStatus: row.eval_status,
    recordedDigest: row.eval_prompt_digest,
    effectiveDigest: effectivePromptDigest(row.system_prompt),
  });
}
