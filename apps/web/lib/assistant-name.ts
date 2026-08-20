/**
 * The assistant's display name, in one place.
 *
 * WHY THIS EXISTS
 *
 * The name was written out by hand in 55 files. Forking to v2 and renaming the
 * assistant to "MIRA 2.0" therefore renamed it in the `assistants` row and
 * nowhere else: the Channels panel on the same screen still said MIRA, and —
 * the part that actually mattered — `SYSTEM_PROMPT` still opened with "You are
 * MIRA" and "Introduce yourself as MIRA", so the v2 bot told staff it was v1.
 *
 * Rupash, on being shown the half-renamed console: "once we release any updated
 * version then it should be updated automatically throughout the system."
 *
 * So the name is read from the environment, once, and everything that shows it
 * to a person imports it from here. Bumping to 3.0 is one variable, not a
 * sweep.
 *
 * NEXT_PUBLIC_ so client components can render it too; it is a product name,
 * not a secret, and it is already visible to anyone who talks to the bot.
 *
 * The fallback is "MIRA" deliberately: v1 sets nothing and must keep reading
 * as MIRA, so this file is safe to merge upstream without changing v1.
 */
export const ASSISTANT_NAME = process.env.NEXT_PUBLIC_ASSISTANT_NAME?.trim() || "MIRA";

/**
 * What the name stands for. Kept beside it because the two are always shown
 * together on the profile card and in the prompt's self-introduction, and
 * because a version suffix belongs on the name, never inside the expansion.
 */
export const ASSISTANT_EXPANSION = "Maintenance Intelligence & Records Assistant";
