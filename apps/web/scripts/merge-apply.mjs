#!/usr/bin/env node
/**
 * The mechanics of folding one client row into another — extracted so there is
 * exactly ONE implementation of it.
 *
 * `merge-rules.mjs` decides WHETHER two rows are the same company (CP0-CP9).
 * This decides WHAT HAPPENS when they are, and the two are deliberately
 * separate: `merge-duplicate-clients.mjs` proves identity from a shared
 * canonical domain, while `merge-markdown-duplicate-clients.mjs` proves it from
 * a shared contact EMAIL plus an export artifact in the name. Different
 * evidence, identical consequences — and a second copy of the consequences is
 * how this repo has repeatedly ended up with two sources of truth that drift
 * (see CLAUDE.md on `readFixtureDates`).
 *
 * Every non-obvious line here was learned from a real defect:
 *
 * - **Order.** References move first, contacts last, delete last of all. The
 *   delete has to come after everything because `maintenance_plans`, `tickets`
 *   and `service_lines` are ON DELETE NO ACTION — Postgres would refuse, which
 *   is the backstop that makes a wrong classification loud instead of lossy.
 *
 * - **The survivor's contacts are RE-READ from the database**, never taken from
 *   a snapshot the caller fetched earlier. Several victims can merge into the
 *   same survivor in one run, and a snapshot cannot see contacts an earlier
 *   iteration already moved there — so the second merge sees no clash and
 *   inserts a duplicate. That produced 4 duplicate (client_id, email) rows,
 *   caught by sync-verify check 7 rather than by anyone reading the code.
 *
 * - **The alias is recorded BEFORE the delete**, because it is the only thing
 *   stopping the next sync from recreating the row it just removed. Laravel's
 *   maintenances rows still carry the old client_name; a row whose project_url
 *   resolves to no website falls back to name matching, finds nothing, and
 *   creates it again. Observed for real with "Agnes".
 *
 * - **An alias already claimed by a DIFFERENT client is reported, not
 *   overwritten** — that is a genuine ambiguity and silently repointing it
 *   would move every future match for that name onto this merge's survivor.
 */

/**
 * Fold `from` into `to`. Caller owns the decision; this owns the consequences.
 *
 * @param {object} supabase        service-role client
 * @param {object} spec
 * @param {string} spec.from       victim client id — deleted at the end
 * @param {string} spec.to         survivor client id
 * @param {string} spec.victimName the victim's stored name, recorded as an alias
 * @param {string} [spec.renameTo] rename the survivor (omit to leave it alone)
 * @param {string} spec.aliasSource `client_aliases.source` — which process did this
 * @param {string} [spec.aliasNote] the evidence, so the merge can be audited later
 * @param {function} spec.cleanName the shared name normaliser (from merge-rules)
 * @returns {Promise<{contactsMoved:number, contactsDeduped:number, aliasRecorded:boolean, ambiguousAlias:object|null}>}
 */
export async function applyClientMerge(supabase, spec) {
  const { from, to, victimName, renameTo, aliasSource, aliasNote, cleanName } = spec;
  if (!from || !to) throw new Error("applyClientMerge: from and to are both required");
  if (from === to) throw new Error(`applyClientMerge: refusing to merge ${from} into itself`);

  for (const table of ["websites", "service_lines", "maintenance_plans", "tickets", "ai_conversations"]) {
    const { error } = await supabase.from(table).update({ client_id: to }).eq("client_id", from);
    if (error) throw new Error(`moving ${table} ${from} -> ${to}: ${error.message}`);
  }

  const { data: survivorContacts, error: scError } = await supabase
    .from("contacts")
    .select("id, full_name, email")
    .eq("client_id", to);
  if (scError) throw new Error(`reading survivor contacts ${to}: ${scError.message}`);
  const { data: victimContacts, error: vcError } = await supabase
    .from("contacts")
    .select("id, full_name, email")
    .eq("client_id", from);
  if (vcError) throw new Error(`reading victim contacts ${from}: ${vcError.message}`);

  const survivorKeys = new Set(survivorContacts.map((c) => (c.email || c.full_name || "").toLowerCase()));
  let contactsMoved = 0;
  let contactsDeduped = 0;
  for (const c of victimContacts) {
    const key = (c.email || c.full_name || "").toLowerCase();
    if (key && survivorKeys.has(key)) {
      const { error } = await supabase.from("contacts").delete().eq("id", c.id);
      if (error) throw new Error(`deleting duplicate contact ${c.id}: ${error.message}`);
      contactsDeduped++;
    } else {
      const { error } = await supabase.from("contacts").update({ client_id: to }).eq("id", c.id);
      if (error) throw new Error(`moving contact ${c.id}: ${error.message}`);
      survivorKeys.add(key);
      contactsMoved++;
    }
  }

  if (renameTo) {
    const { error } = await supabase.from("clients").update({ name: renameTo }).eq("id", to);
    if (error) throw new Error(`renaming survivor ${to}: ${error.message}`);
  }

  let aliasRecorded = false;
  let ambiguousAlias = null;
  const alias = cleanName(victimName).toLowerCase();
  if (alias) {
    const { data: existing, error: aErr } = await supabase
      .from("client_aliases")
      .select("client_id")
      .eq("alias", alias)
      .maybeSingle();
    if (aErr) throw new Error(`reading alias "${alias}": ${aErr.message}`);
    if (!existing) {
      const { error } = await supabase
        .from("client_aliases")
        .insert({ alias, client_id: to, source: aliasSource, note: aliasNote ?? null });
      if (error) throw new Error(`recording alias "${alias}": ${error.message}`);
      aliasRecorded = true;
    } else if (existing.client_id !== to) {
      ambiguousAlias = { alias, alreadyPointsTo: existing.client_id, wantedToPointTo: to };
    }
  }

  const { error: delError } = await supabase.from("clients").delete().eq("id", from);
  if (delError) throw new Error(`deleting merged client ${from}: ${delError.message}`);

  return { contactsMoved, contactsDeduped, aliasRecorded, ambiguousAlias };
}
