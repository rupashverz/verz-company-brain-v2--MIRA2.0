import { supabaseService } from "./supabase.ts";

/**
 * Policy settings, editable from the console instead of by deploying.
 * Roadmap §2.12.2, migration 0061.
 *
 * THE RESOLUTION ORDER IS THE WHOLE DESIGN:
 *
 *     a non-null row in `settings`  →  the environment variable  →  the
 *     hardcoded default that reader already had
 *
 * Every row ships NULL, so on the day 0061 is applied every reader falls
 * through to exactly the environment variable it read yesterday and behaviour
 * is byte-identical. A settings table that changes the running system the
 * moment it exists is how a "safe" migration takes an assistant off the air.
 *
 * READS ARE SYNCHRONOUS, REFRESHES ARE NOT, and that is deliberate rather than
 * awkward. `accessMode()` inside `resolveIdentity` is sync, and making it async
 * would ripple through every caller of the access resolver — the one piece of
 * code in this repo that most needs to stay easy to read. So callers `await
 * refreshSettings()` once at the top of a request and then read synchronously.
 *
 * A FAILED REFRESH KEEPS THE LAST KNOWN VALUES AND FALLS BACK TO THE
 * ENVIRONMENT. It never throws and it never silently flips a security setting
 * to its permissive default: `setting()` returns undefined for an unknown key,
 * and each reader applies its own existing default, which is the behaviour it
 * had before this file existed.
 */

const TTL_MS = 30_000;

let cache = new Map<string, string | null>();
let loadedAt = 0;
let inFlight: Promise<void> | null = null;

/**
 * Pull the table into memory, at most once every 30 seconds.
 *
 * Thirty seconds is the same promise the Models screen already makes about a
 * tier change ("takes effect within a minute"), and it keeps `/api/brain/ask`
 * from adding a database round trip to every question for a table of four rows.
 * `revalidateSettings()` drops it immediately after a console edit, so the
 * person who just changed something does not watch a stale value for half a
 * minute and conclude it did not save.
 */
export async function refreshSettings(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < TTL_MS) return;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const { data, error } = await supabaseService()
        .from("settings")
        .select("key, value");
      // Checked, not assumed: PostgREST answers a missing table or a bad column
      // with an ERROR and a null body, which reads exactly like "no rows" if
      // nobody looks. That equivalence has cost this project four bugs.
      if (error) {
        console.error("[settings] refresh failed, keeping previous values", error.message);
        return;
      }
      cache = new Map((data ?? []).map((r) => [r.key as string, (r.value ?? null) as string | null]));
      loadedAt = Date.now();
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

/** Forget the cache, so the next read reflects an edit made a moment ago. */
export function revalidateSettings(): void {
  loadedAt = 0;
}

/**
 * The configured value, or undefined to mean "nobody has decided, use yours".
 *
 * Trimmed, and an empty string counts as undecided. Both matter: a value typed
 * into a form arrives with whitespace, and PowerShell appends a carriage return
 * when it pipes — `"whitelist\r" === "whitelist"` is false, which is precisely
 * how access control once sat switched off while every listing showed it on.
 */
export function setting(key: string): string | undefined {
  const raw = cache.get(key);
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** The configured value, falling back to the environment, then to `fallback`. */
export function settingOrEnv(key: string, fallback = ""): string {
  return setting(key) ?? (process.env[key] ?? "").trim() ?? fallback;
}

/** Where a value is coming from right now, for the Settings screen to show. */
export function settingSource(key: string): "database" | "environment" | "default" {
  if (setting(key) !== undefined) return "database";
  if ((process.env[key] ?? "").trim() !== "") return "environment";
  return "default";
}
