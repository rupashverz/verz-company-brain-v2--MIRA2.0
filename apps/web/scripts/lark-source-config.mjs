/**
 * 16.F.6 (0143) — where sync-lark.mjs's base/table parameters actually live.
 *
 * WHY THIS IS ITS OWN FILE, NOT INLINE IN sync-lark.mjs.
 *
 * `sync-lark.mjs` calls `main()` unconditionally at the bottom of the file —
 * no `import.meta.url` guard — so importing it anywhere, including from an
 * eval, runs the whole sync as a side effect of the import. That makes the
 * resolution logic here untestable in place: the only way to exercise it
 * without hardcoded credentials and a live sync run would be to re-derive
 * the same branching in the eval, which is the exact `readFixtureDates()`
 * failure this repo keeps re-finding — a test that agrees with a copy of
 * itself, not with the code that ships. Same reasoning `dept-ownership.mjs`
 * already gives for existing outside `sync-lark.mjs` and `sync-lark-wiki.mjs`.
 *
 * WHAT IT DOES. Reads `connections.config` (0143) for a given connection key
 * and returns `{ baseToken, tableId, source }`, falling back to the
 * hardcoded, historically-verified defaults — with a console warning naming
 * WHY — if migration 0143 has not been applied yet, the row or its config is
 * empty, or the database cannot be reached at all.
 *
 * NEVER THROWS. `sync-lark.mjs` runs on a live 02:45 cron; a sync that has
 * read the same base every night since 2026-08-15 must not start failing
 * because of how it looks up its OWN parameters. Same "additive migration,
 * behaviour-preserving until the deploy catches up" discipline
 * `dept-ownership.mjs`'s `pending` state already applies to `connections.scope`.
 */

// Historically verified 2026-08-15 (sync-lark.mjs's own header comment, the
// production-base note). Kept here as the fallback so a database one
// migration behind, or unreachable outright, still has a real value to sync
// against instead of failing the whole run over its own bookkeeping.
export const DEFAULT_BASE_TOKEN = "ONS5b3T0RaFxcjsdq5buaQP1smd";
export const DEFAULT_TABLE_ID = "tblXOwOgQnqtrMxs";

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} supabase
 * @param {string} connectionKey - the `connections.key` to read config from
 * @returns {Promise<{baseToken: string, tableId: string, source: string}>}
 */
export async function resolveLarkSourceConfig(supabase, connectionKey) {
  const fallback = {
    baseToken: DEFAULT_BASE_TOKEN,
    tableId: DEFAULT_TABLE_ID,
    source: "hardcoded fallback (script constant)",
  };
  try {
    // Not optional — see CLAUDE.md on PostgREST's silent failure on a bad
    // column name: an unchecked `error` here would read a migration that
    // has not landed yet as "no base_token configured" rather than as what
    // it is, and warn with the wrong reason.
    const { data, error } = await supabase
      .from("connections")
      .select("config")
      .eq("key", connectionKey)
      .maybeSingle();

    if (error) {
      const missing = /column .*config.* does not exist|relation .* does not exist|schema cache/i.test(
        error.message ?? ""
      );
      console.warn(
        missing
          ? `  NOTE: migration 0143 has not been applied yet (no connections.config column) — using the hardcoded BASE_TOKEN/TABLE_ID.`
          : `  NOTE: could not read connections.config (${error.message}) — using the hardcoded BASE_TOKEN/TABLE_ID.`
      );
      return fallback;
    }

    const cfg = data?.config;
    const baseToken = cfg && typeof cfg === "object" ? cfg.base_token : null;
    const tableId = cfg && typeof cfg === "object" ? cfg.table_id : null;

    if (!baseToken || !tableId) {
      console.warn(
        `  NOTE: connections.config for "${connectionKey}" has no base_token/table_id yet (${
          data ? "row exists, config incomplete" : "row not found"
        }) — using the hardcoded BASE_TOKEN/TABLE_ID.`
      );
      return fallback;
    }

    console.log(`  Reading Lark base/table from connections.config (row "${connectionKey}").`);
    return { baseToken, tableId, source: "connections.config" };
  } catch (err) {
    // No credentials, DNS failure, a transport error — the shape every eval
    // in this repo already has to survive with no Supabase reachable at all.
    console.warn(
      `  NOTE: could not reach the database to read connections.config (${
        err?.message ?? err
      }) — using the hardcoded BASE_TOKEN/TABLE_ID.`
    );
    return fallback;
  }
}
