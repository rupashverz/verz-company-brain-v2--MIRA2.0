import type { SupabaseClient } from "@supabase/supabase-js";
import { SYSTEM_PROMPT } from "./reasoner";
import { MIRA_INTRODUCTION } from "./introduction";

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
    .select("system_prompt, introduction")
    .eq("key", assistantKey)
    .maybeSingle();

  // A database problem must never leave the assistant mute or unprompted. The
  // built-in is a correct answer to "what should it say", not a degraded one.
  if (error) console.error(`[assistant-config] falling back to built-ins for ${assistantKey}`, error);

  const prompt = storedOrBuiltIn(data?.system_prompt, SYSTEM_PROMPT);
  const intro = storedOrBuiltIn(data?.introduction, MIRA_INTRODUCTION);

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
): Promise<{ systemPrompt: string; source: "version" } | null> {
  const { data, error } = await supabase
    .from("assistant_prompt_versions")
    .select("system_prompt")
    .eq("id", versionId)
    .eq("assistant_key", assistantKey)
    .maybeSingle();

  if (error || !data) return null;
  return { systemPrompt: storedOrBuiltIn(data.system_prompt, SYSTEM_PROMPT).value, source: "version" };
}
