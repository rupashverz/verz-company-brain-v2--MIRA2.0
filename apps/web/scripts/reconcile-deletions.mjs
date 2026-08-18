/**
 * Which local rows were deleted at source, and which came back.
 *
 * EXTRACTED AS A PURE FUNCTION BECAUSE THE ALTERNATIVE COULD NOT BE TESTED.
 * The Laravel MySQL host IP-whitelists, so `sync-laravel.mjs` cannot run from a
 * laptop at all — it needs the VPS. A deletion rule written inline there would
 * ship having never executed, and the failure mode of this particular rule is
 * tombstoning live contracts, which is not something to discover in production.
 * Everything that decides is here and takes plain arguments; the sync keeps
 * only the database calls.
 *
 * THE GUARDS ARE THE WHOLE SAFETY STORY, so they refuse rather than warn:
 *
 *  - **A partial fetch is not evidence of absence.** `--limit` runs, and a query
 *    that died halfway, both hand back a subset that looks exactly like a full
 *    table. Marking against one would tombstone every row outside it. The caller
 *    must state that the fetch was complete, and this refuses to decide if not.
 *
 *  - **An empty fetch is never a mass deletion.** If Laravel returns zero rows,
 *    the overwhelmingly likelier explanation is a broken query, a wrong
 *    database, or a permission change — not that Verz deleted every contract.
 *
 *  - **A large proportion disappearing needs a human.** 0067 found 1,000 Lark
 *    records genuinely deleted in one housekeeping pass, so a big number is not
 *    automatically wrong — but it is automatically worth confirming. Over the
 *    threshold this refuses and asks for an explicit flag.
 *
 *  - **Rows with no source id are never candidates.** The seed fixture has no
 *    `laravel_maintenance_id`, and "absent from the source" is meaningless for a
 *    row that never came from it.
 *
 * REVIVAL IS HANDLED IN THE SAME PASS, and matters as much as the marking: a
 * record restored in the portal must lose its tombstone, or it stays invisible
 * to every renewal view while being perfectly live at source. That is this same
 * bug pointed the other way, and 0067's integrity checks police both directions
 * for exactly this reason.
 */

/** Refuse rather than guess when the fetch cannot be trusted. */
export class UnsafeDeletionReconcile extends Error {}

/**
 * @param {object} input
 * @param {Set<string|number>|Array<string|number>} input.sourceIds  every id the source returned
 * @param {Array<{id:string, source_id:string|number|null, source_deleted_at:string|null}>} input.localRows
 * @param {boolean} input.fetchWasComplete  caller asserts the fetch was the WHOLE table
 * @param {boolean} [input.allowMassDelete] operator override for a large drop
 * @param {number}  [input.massDeleteRatio] proportion above which a human is required
 * @returns {{toMark:Array<object>, toUnmark:Array<object>, skippedNoSourceId:number, ratio:number}}
 */
export function planDeletionReconcile({
  sourceIds,
  localRows,
  fetchWasComplete,
  allowMassDelete = false,
  massDeleteRatio = 0.1,
}) {
  if (!fetchWasComplete) {
    throw new UnsafeDeletionReconcile(
      "refusing to reconcile deletions: the caller did not confirm the fetch was the complete table. " +
        "A --limit run or a half-failed query looks identical to a table that shrank."
    );
  }

  const present = sourceIds instanceof Set ? sourceIds : new Set(sourceIds);
  // Ids arrive as numbers from MySQL and as strings from PostgREST. Comparing
  // them raw silently matches nothing and tombstones the entire table.
  const presentKeys = new Set([...present].map((v) => String(v)));

  if (presentKeys.size === 0) {
    throw new UnsafeDeletionReconcile(
      "refusing to reconcile deletions: the source returned zero rows. A broken query, the wrong " +
        "database or a revoked grant all look like this, and none of them mean every record was deleted."
    );
  }

  let skippedNoSourceId = 0;
  const toMark = [];
  const toUnmark = [];

  for (const row of localRows) {
    if (row.source_id == null || row.source_id === "") {
      skippedNoSourceId++;
      continue;
    }
    const stillThere = presentKeys.has(String(row.source_id));
    if (!stillThere && !row.source_deleted_at) toMark.push(row);
    if (stillThere && row.source_deleted_at) toUnmark.push(row);
  }

  const withSourceId = localRows.length - skippedNoSourceId;
  const ratio = withSourceId > 0 ? toMark.length / withSourceId : 0;

  if (ratio > massDeleteRatio && !allowMassDelete) {
    throw new UnsafeDeletionReconcile(
      `refusing to mark ${toMark.length} of ${withSourceId} rows (${(ratio * 100).toFixed(1)}%) as deleted at source. ` +
        `That is above the ${(massDeleteRatio * 100).toFixed(0)}% threshold. If the source really did shrink that much, ` +
        `re-run with --allow-mass-delete after checking the source directly.`
    );
  }

  return { toMark, toUnmark, skippedNoSourceId, ratio };
}
