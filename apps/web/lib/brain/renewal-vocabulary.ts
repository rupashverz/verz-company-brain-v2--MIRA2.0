/**
 * THE RENEWAL VOCABULARY — one implementation, three callers.
 *
 * ROADMAP 16.A.10, migration 0112. `scripts/renewal-measure.mjs` says what the
 * database contains; this file says what each of those words MEANS to the
 * queue. It is deliberately a translation table and not a design: staff have
 * been typing these eighteen words into Lark for years, and **a state machine
 * whose states nobody will set is worse than a missing one.**
 *
 * The seeder, the CLI report and the admin screen all read this. Not three
 * copies — the `readFixtureDates()` lesson, where the same prompt scored 9/9
 * from the CLI and 8/9 on screen with nothing to say which was lying.
 *
 * ── RAW NODE MUST BE ABLE TO LOAD THIS ──────────────────────────────────────
 *
 * `scripts/renewal-seed.mjs` imports it directly, so: no `@/` alias, no
 * extensionless relative import, no enum, no parameter property, no decorator.
 * `scripts/check-eval-imports.mjs` enforces that for everything an eval reaches.
 *
 * ── THE TWO AXES, AND WHY THEY ARE NOT ONE COLUMN ───────────────────────────
 *
 *   STATUS   where the work stands.   Mutable, sweepable, corrigible.
 *   OUTCOME  what was observed.       NULL until something is.
 *
 * Six of the eighteen values are statuses and never outcomes — `to renew`,
 * `pending renew`, `no reply`, `in discussion`, `issue pending`,
 * `suspended service`. Recording "no reply" as a way a renewal ENDED would
 * count 143 live silences as decisions, which is the specific lie a queue
 * built on this column would otherwise tell.
 *
 * ── THE RULE THAT MAKES `renewed` USABLE ────────────────────────────────────
 *
 * **A note may only close a cycle that has already come due.**
 *
 * 1,587 of the 1,607 lines marked `renewed` have an expiry in the FUTURE, and
 * 50 of them fall due within the next 30 days. The word describes the renewal
 * that PUSHED the expiry out — the previous cycle — and it stays on the row
 * unchanged while the line becomes due again. Reading it as "this cycle is
 * handled" would mark 237 of the next 90 days' renewals done before anybody
 * touched them.
 *
 * So `classifyNote` takes whether the cycle is due. Before the due date an
 * outcome word sets the STATUS only; the verbatim text still travels into
 * `renewal_queue.source_note`, so the screen can show "Lark says: renewed"
 * beside an open row and a person can decide. That is the difference between
 * evidence and a conclusion.
 */

/** Every outcome the queue records. Matches 0112's check constraint exactly. */
export const OUTCOMES = [
  "renewed",
  "renewed_upgraded",
  "renewed_downgraded",
  "declined",
  "lapsed",
  "left",
  "ceased",
  "cancelled",
] as const;

export type RenewalOutcome = (typeof OUTCOMES)[number];

/** Where the work stands. Matches 0112's `status` check constraint. */
export const STATUSES = ["open", "awaiting_client", "blocked", "closed"] as const;
export type RenewalStatus = (typeof STATUSES)[number];

/**
 * What `v_renewal_queue.queue_state` can be. `source_removed` is not a status
 * on the table — it is `source_removed_at` folded in by the view, so that a
 * line reappearing in the Lark Base restores the row's real status untouched.
 */
export const QUEUE_STATES = [...STATUSES, "source_removed"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

/** True for the three outcomes that kept the revenue. Mirrors the generated
 *  `renewal_queue.kept` column; the database is the authority, this is for
 *  code that has a value in hand and no row yet. */
export function isKept(outcome: RenewalOutcome | null | undefined): boolean | null {
  if (!outcome) return null;
  return outcome === "renewed" || outcome === "renewed_upgraded" || outcome === "renewed_downgraded";
}

/**
 * Fold a `renew_note` to its comparison key.
 *
 * Lark's `renew_note` is a `select`, so the values are curated — but case and
 * spacing still vary between whoever configured the options, and "No Reply" and
 * "no reply" are one fact. NFKC first for the same reason the question
 * normaliser does it: some IMEs send full-width characters.
 */
export function normaliseNote(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

interface NoteRule {
  /** Set when the word describes how the renewal ENDED. */
  outcome?: RenewalOutcome;
  /** Set when the word describes where the WORK stands instead. */
  status?: Exclude<RenewalStatus, "closed">;
  /** Live count at 2026-08-24, for the reader and for the record. */
  seen: number;
  /** Why this word maps where it does. Printed by the report on request. */
  why: string;
}

/**
 * THE TRANSLATION TABLE. All eighteen values, every one accounted for.
 *
 * Counts are `all rows / live rows` measured 2026-08-24; `seen` carries the
 * all-rows figure. They are documentation, not logic — nothing reads them to
 * decide anything, and `renewal-measure.mjs` re-derives them on demand.
 */
export const NOTE_RULES: Record<string, NoteRule> = {
  // ---- kept the revenue -----------------------------------------------------
  renewed: {
    outcome: "renewed",
    seen: 1607,
    why: "Renewed. 1,587 of these sit on a FUTURE expiry, so the word is about the cycle that already closed — it can only close a cycle that has come due.",
  },
  upgraded: {
    outcome: "renewed_upgraded",
    seen: 19,
    why: "A renewal onto a larger plan. Kept apart from `renewed` for the commercial direction, not because `kept` differs — it does not.",
  },
  downgraded: {
    outcome: "renewed_downgraded",
    seen: 30,
    why: "A renewal onto a smaller plan. Still a renewal; `kept` is true. These average 2.4 years purchased against renewed's 5.8.",
  },

  // ---- lost it, and the three reasons are not interchangeable ---------------
  "reply no renew": {
    outcome: "declined",
    seen: 260,
    why: "The client was asked and SAID NO. A decision, communicated — somebody can be told why, and it is not a process failure.",
  },
  "let expire": {
    outcome: "lapsed",
    seen: 224,
    why: "The date passed and nobody decided. Nothing was communicated in either direction. This is the one that is a process failure rather than a commercial result, which is why it is not folded into `declined`.",
  },
  "migrating out": {
    outcome: "left",
    seen: 110,
    why: "The service is moving to another provider. Collapsed with the three spellings below: the difference between them is how far the MIGRATION has got, which is a different workstream — the renewal is settled either way.",
  },
  "migrate out done": {
    outcome: "left",
    seen: 9,
    why: "The migration finished. Same renewal outcome as `migrating out`; only the migration's own progress differs, and the verbatim text survives in source_note.",
  },
  "moved out from verz": {
    outcome: "left",
    seen: 28,
    why: "Gone to another provider. A win-back target, which `declined` and `lapsed` are not.",
  },
  "not under us": {
    outcome: "left",
    seen: 10,
    why: "No longer managed here. All ten are past-expiry domains and hosting, so this is a departure recorded after the fact rather than a live state.",
  },
  "closed down": {
    outcome: "ceased",
    seen: 16,
    why: "The client stopped existing. Kept apart from `left` and `declined` because nobody could have saved it and there is nothing to win back — folding it in would make both of those numbers quietly wrong.",
  },
  cancelled: {
    outcome: "cancelled",
    seen: 6,
    why: "Ended deliberately rather than allowed to run out. Distinct from `lapsed`, where nobody acted, and from `declined`, which happens at renewal time.",
  },
  terminated: {
    outcome: "cancelled",
    seen: 2,
    why: "Same act as `cancelled`, different word. This one is spelling.",
  },

  // ---- not outcomes at all: where the work stands ---------------------------
  "to renew": {
    status: "open",
    seen: 211,
    why: "Intent, not result. 208 of the 211 have a future expiry and status Active — this IS the forward queue, already being kept by hand in a text column.",
  },
  "pending renew": {
    status: "open",
    seen: 4,
    why: "Same as `to renew`. All four sit on already-expired SSL lines, which is a lapse waiting to be recorded, not a lapse recorded.",
  },
  "no reply": {
    status: "awaiting_client",
    seen: 158,
    why: "We asked; they have not answered. SILENCE IS NOT A DECISION — recording 143 live rows of it as an outcome is the specific lie this split exists to prevent. Not one of the 158 is future-dated, so every one is a chase that ran out of time.",
  },
  "in discussion": {
    status: "awaiting_client",
    seen: 2,
    why: "The conversation is live and nothing has been decided. Both rows are already tombstoned and past expiry, so this is a state that goes stale rather than resolving.",
  },
  "issue pending": {
    status: "blocked",
    seen: 1,
    why: "Something else has to be fixed before the renewal can happen. One row, and it is the right home for anything similar later.",
  },
  "suspended service": {
    status: "blocked",
    seen: 10,
    why: "The service is off. Not an outcome: 2 of the 10 are Active with a future expiry, so this is a live operational state, and suspension is reversible in a way cancellation is not.",
  },
};

export interface NoteClassification {
  status: RenewalStatus;
  outcome: RenewalOutcome | null;
  /** The normalised key this was matched on. "" when the note was blank. */
  key: string;
  /** False when the note was not one of the eighteen known values. */
  known: boolean;
  /**
   * True when an outcome-bearing note was set aside because the cycle has not
   * come due. The row stays open and the text stays in `source_note`; this flag
   * is what the reader counts to show how often the note is about a previous
   * cycle. 237 of the next 90 days' renewals are in this state today.
   */
  deferredToEarlierCycle: boolean;
  why: string;
}

/**
 * Classify one `renew_note` for one cycle.
 *
 * `isDue` — has `due_on` arrived? An outcome may only close a cycle that has.
 * See the header: the note carries no cycle of its own, so before the due date
 * it is evidence about the PREVIOUS renewal and nothing else.
 */
export function classifyNote(note: unknown, isDue: boolean): NoteClassification {
  const key = normaliseNote(note);

  if (!key) {
    return {
      status: "open",
      outcome: null,
      key: "",
      known: true,
      deferredToEarlierCycle: false,
      why: "No note. 1 of the 113 lines that lapsed in the last 90 days is in this state — the item's original premise said 70.",
    };
  }

  const rule = NOTE_RULES[key];
  if (!rule) {
    return {
      status: "open",
      outcome: null,
      key,
      known: false,
      deferredToEarlierCycle: false,
      why: `"${key}" is not one of the eighteen known values. Carried as open rather than guessed at — a new option in the Lark Base should be added to NOTE_RULES deliberately, not classified by whoever wrote the regex.`,
    };
  }

  if (rule.status) {
    return {
      status: rule.status,
      outcome: null,
      key,
      known: true,
      deferredToEarlierCycle: false,
      why: rule.why,
    };
  }

  const outcome = rule.outcome as RenewalOutcome;

  if (!isDue) {
    return {
      status: "open",
      outcome: null,
      key,
      known: true,
      deferredToEarlierCycle: true,
      why: `"${key}" describes a renewal, but this cycle is not due yet, so the word is about the PREVIOUS one. Left open with the text kept in source_note.`,
    };
  }

  return {
    status: "closed",
    outcome,
    key,
    known: true,
    deferredToEarlierCycle: false,
    why: rule.why,
  };
}

// ---------------------------------------------------------------------------
// Presentation. Here rather than in the page so the CLI report and the screen
// name the same state the same way — the one thing two readers of one table
// must not do differently.
// ---------------------------------------------------------------------------

export type Tone = "neutral" | "success" | "warning" | "danger" | "brand";

export const STATE_LABEL: Record<QueueState, string> = {
  open: "Open",
  awaiting_client: "Awaiting client",
  blocked: "Blocked",
  closed: "Closed",
  source_removed: "Removed at source",
};

export const STATE_TONE: Record<QueueState, Tone> = {
  open: "brand",
  awaiting_client: "warning",
  blocked: "danger",
  closed: "neutral",
  source_removed: "neutral",
};

export const OUTCOME_LABEL: Record<RenewalOutcome, string> = {
  renewed: "Renewed",
  renewed_upgraded: "Renewed — upgraded",
  renewed_downgraded: "Renewed — downgraded",
  declined: "Declined",
  lapsed: "Lapsed",
  left: "Left",
  ceased: "Ceased trading",
  cancelled: "Cancelled",
};

/** One sentence per outcome, for the tooltip that stops a count being misread. */
export const OUTCOME_MEANING: Record<RenewalOutcome, string> = {
  renewed: "Renewed on the same plan.",
  renewed_upgraded: "Renewed onto a larger plan.",
  renewed_downgraded: "Renewed onto a smaller plan. Still kept.",
  declined: "The client was asked and said no. A decision they communicated.",
  lapsed: "The date passed and nobody decided, either way. A process failure, not a commercial result.",
  left: "The service moved to another provider, or is no longer managed here. A win-back target.",
  ceased: "The client stopped trading. Nothing to win back.",
  cancelled: "Ended deliberately rather than allowed to run out.",
};

export const OUTCOME_TONE: Record<RenewalOutcome, Tone> = {
  renewed: "success",
  renewed_upgraded: "success",
  renewed_downgraded: "success",
  declined: "neutral",
  lapsed: "danger",
  left: "warning",
  ceased: "neutral",
  cancelled: "warning",
};

/** Stable display order — best outcome first, then the ways it was lost. */
export const OUTCOME_ORDER: RenewalOutcome[] = [
  "renewed",
  "renewed_upgraded",
  "renewed_downgraded",
  "declined",
  "lapsed",
  "left",
  "cancelled",
  "ceased",
];

export const STATE_ORDER: QueueState[] = [
  "open",
  "awaiting_client",
  "blocked",
  "closed",
  "source_removed",
];
