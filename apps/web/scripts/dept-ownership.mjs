/**
 * ONE DEFINITION OF "WHICH DEPARTMENT OWNS WHAT THIS SYNC IS ABOUT TO WRITE".
 *
 * 16.B.9: *"Every ingested row carries the department that owns it, written by
 * the sync that brought it in — a Lark base is registered against a department
 * and everything from it inherits that."*
 *
 * Two syncs import this — `sync-lark.mjs` and `sync-lark-wiki.mjs` — and that
 * is exactly why it is a file and not two copies of four lines. Two callers
 * deciding independently what a connection's class means is the
 * `readFixtureDates()` failure this repo keeps re-learning, and here the two
 * answers would be "which rows are private" rather than "which date is right".
 *
 * WHAT IT IS FOR, PRACTICALLY. A sync writes into one of two kinds of table:
 *
 *   COMPANY tables — clients, websites, contacts, tickets, service_lines.
 *     These have no department column and never will (16.B.9 lists them as the
 *     shared class). A sync writing them must be reading a `company` source.
 *   DEPARTMENT-OWNED tables — knowledge_documents today.
 *     These carry `department_key`, and the value comes from here.
 *
 * THE FAIL DIRECTION, WHICH IS THE POINT OF THE FILE.
 *
 * Every one of these throws rather than falling back. A sync that cannot
 * establish who owns what it is about to write must not write it — the same
 * call `isExternalDomain()` makes about an unrecognised email domain, and for
 * the same reason: *"an unrecognised domain gets nothing until a human looks at
 * it, which is the direction every other decision in this system fails."*
 *
 * A missing `connections` row throws. A row whose `scope` is null throws. An
 * unrecognised `scope` value throws rather than being read as `company`,
 * because "unrecognised falls back to the strict path, never the open one" is
 * already the rule for `dm_policy`.
 *
 * ── THE ONE CASE THAT IS NOT A REFUSAL, AND WHY ─────────────────────────────
 *
 * A database where migration 0123 has not been applied yet has no `scope`
 * column at all. That is NOT an undeclared source — it is the mechanism not
 * existing, and it is a state this repo creates on purpose: additive migration
 * first, code second, and CLAUDE.md's migrate-before-deploy section says the
 * window is the price. `sync-lark.mjs` runs on a live 02:45 cron, so a blanket
 * refusal here would turn a few hours of ordering into a failed nightly sync.
 *
 * So the missing column is reported as `pending`, and the two assertions differ
 * on it, because they are asking different questions:
 *
 *   assertCompanyScope   PROCEEDS, loudly. It writes tables that have no
 *                        department column in any version of the schema, so
 *                        pre-0123 behaviour is exactly post-0123 behaviour and
 *                        the guard is about a FUTURE misconfiguration.
 *   assertDepartmentScope REFUSES. It must return a department to stamp, there
 *                        is none, and writing untagged documents is precisely
 *                        the corpus 16.B.9 exists to prevent.
 *
 * `npm run eval:departments --require-db` is what stops `pending` becoming a
 * permanent state nobody notices.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It does not know which Lark base or wiki a
 * connection reads — those tokens are still constants in the two sync scripts.
 * That is 16.F.6's source registry, and it is what turns "a second department
 * is a second script" into "a second department is a row".
 */

/**
 * Read a connection's declared class.
 *
 * @returns {Promise<{key: string, scope: "company"|"department"|"pending", departmentKey: string|null}>}
 */
export async function connectionScope(supabase, connectionKey) {
  const { data, error } = await supabase
    .from("connections")
    .select("key, scope, department_key")
    .eq("key", connectionKey)
    .maybeSingle();

  // Not optional. PostgREST returns an ERROR for a column that does not exist
  // and an unchecked error reads as "no rows" — which here would read as "this
  // connection is not registered" and produce a confidently wrong refusal.
  // Verified against the live v2 database before relying on the match:
  // `column connections.scope does not exist`, code 42703.
  if (error) {
    if (error.code === "42703" || /column .*scope.* does not exist|schema cache/i.test(error.message ?? "")) {
      return { key: connectionKey, scope: "pending", departmentKey: null };
    }
    throw new Error(`could not read connection "${connectionKey}": ${error.message}`);
  }

  if (!data) {
    throw new Error(
      `connection "${connectionKey}" is not registered. A sync may not write rows for a source ` +
        `nobody has declared the ownership of — add the connections row first (16.B.9).`
    );
  }

  return classify(data);
}

/**
 * The rule itself, pure, so the eval can construct the second department that
 * does not exist yet instead of waiting for one.
 */
export function classify(row) {
  const key = row?.key ?? "(unnamed)";
  const scope = row?.scope ?? null;
  const departmentKey = row?.department_key ?? null;

  if (scope === null || scope === "") {
    throw new Error(
      `connection "${key}" has not declared a scope. Un-scoped means PRIVATE, never shared (16.B.9) — ` +
        `so this is a refusal, not a default.`
    );
  }
  if (scope !== "company" && scope !== "department") {
    throw new Error(
      `connection "${key}" declares an unrecognised scope "${scope}". An unrecognised value falls ` +
        `back to the strict path, never the open one.`
    );
  }
  if (scope === "department" && !departmentKey) {
    throw new Error(
      `connection "${key}" is department-scoped and names no department. The database CHECK forbids ` +
        `this row; seeing it here means the constraint was dropped.`
    );
  }
  if (scope === "company" && departmentKey) {
    throw new Error(
      `connection "${key}" is company-scoped and also names department "${departmentKey}". ` +
        `Those cannot both be true.`
    );
  }
  return { key, scope, departmentKey };
}

/**
 * Assert that this connection may feed the SHARED tables.
 *
 * `sync-lark.mjs` writes clients, websites, contacts and service_lines, none of
 * which carries a department column. If someone registers that Lark base
 * against a department, the honest answer is not to silently write the rows
 * into a company-wide table — it is to stop and say that a department's own
 * Base needs somewhere of its own to land.
 */
export function assertCompanyScope(decl, tables) {
  if (decl.scope === "pending") {
    console.warn(
      `  NOTE: migration 0123 is not applied, so connection "${decl.key}" cannot declare which\n` +
        `  department owns its rows. Proceeding — every table this sync writes (${tables.join(", ")})\n` +
        `  is company-shared in every version of the schema, so this run behaves exactly as it did\n` +
        `  yesterday. Apply 0123 and re-run \`npm run eval:departments -- --require-db\`.`
    );
    return decl;
  }
  if (decl.scope !== "company") {
    throw new Error(
      `connection "${decl.key}" is registered to department "${decl.departmentKey}", but this sync ` +
        `writes ${tables.join(", ")} — company-shared tables with no department column. ` +
        `Writing would file one department's records as everybody's. A department-owned Base needs ` +
        `its own destination (16.F.6), not this one.`
    );
  }
  return decl;
}

/**
 * Assert that this connection owns what it brings in, and return the department
 * every row must be stamped with.
 */
export function assertDepartmentScope(decl) {
  if (decl.scope === "pending") {
    throw new Error(
      `connection "${decl.key}": migration 0123 has not been applied, so there is no department to ` +
        `stamp on the rows this sync ingests. Writing them anyway would produce exactly the untagged ` +
        `corpus 16.B.9 exists to prevent — the 2,421 service lines again. Apply 0123 first.`
    );
  }
  if (decl.scope !== "department") {
    throw new Error(
      `connection "${decl.key}" is company-scoped, so the rows it ingests are owned by nobody in ` +
        `particular — but this sync writes a table whose rows must name an owner. Register the ` +
        `connection against a department (16.B.9) before running it.`
    );
  }
  return decl.departmentKey;
}
