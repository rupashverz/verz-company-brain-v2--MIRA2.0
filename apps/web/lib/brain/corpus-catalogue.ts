/**
 * WHICH QUESTIONS ARE GRADED, HOW, AND ON WHOSE AUTHORITY.
 *
 * ROADMAP 16.A.1, migration 0105. `corpus-measure.mjs` says what was asked;
 * this file says what is KNOWN about the right answer. It is deliberately
 * short, and the shortness is the point: **155 distinct questions of which ~30
 * are genuinely graded is worth more than 155 confident guesses.** Rupash's
 * standing rule is measure, don't estimate, and an expected answer invented by
 * whoever built the corpus is an estimate with a schema around it.
 *
 * ── THE THREE THINGS THIS FILE MAY CONTAIN ──────────────────────────────────
 *
 *   EXCLUSIONS   questions that will never be asked by the runner, each with a
 *                stated reason. "ping" is not a question; "what about tomorrow?"
 *                is not answerable without the turn before it.
 *
 *   DERIVED      a RESOLVER SPEC, never an answer. The expected value is read
 *                from the database at run time, so a Lark Base sync that moves
 *                an expiry cannot turn a correct answer into a failure.
 *
 *   HUMAN        an expectation a PERSON stated, with the citation recorded in
 *                `graded_by_citation`. There are few, because there are few.
 *
 * Everything not named here is carried as `ungraded`, asked only under `--all`,
 * and reported as ungraded on every run. That is a legitimate state, not a gap
 * to be filled in with plausible text.
 *
 * ── WHY THERE IS NO GRADE DERIVED FROM A PAST ANSWER ────────────────────────
 *
 * `ai_conversations.rating` is 0 of 625 rows, so there is no human verdict
 * anywhere in the data to promote. The seeder still records past answers, as
 * `prior_run` BASELINES — they detect that an answer changed, which is most of
 * what a component swap needs — but a baseline never produces a pass. The
 * worked example is in 0105's header: conversation
 * `71bfc46c-7910-4cdf-b93d-0d03e49d49d5` is a confidently WRONG answer, and
 * freezing it as the expectation would have the corpus certify the bug.
 *
 * ── WHAT IS DELIBERATELY NOT GRADED HERE ────────────────────────────────────
 *
 * * **The 25 "Which Verz client is X?" variants.** They are real corpus rows
 *   and they are carried, but they are the questions `evals/search-combinations.mjs`
 *   already generates and gates on (23/23). Grading them here would create a
 *   second definition of the same pass criteria — the failure eval-suite.ts's
 *   header is entirely about — and would double the cost of a corpus run for
 *   no extra signal. One representative is graded so the corpus is not blind
 *   to the shape; the rest defer to `npm run eval:search`.
 *
 * * **The nine ABC fixture questions.** Same reasoning: `eval-suite.ts` owns
 *   them, both its runners import it, and a copy here would be the third.
 *
 * * **Relative-date counting questions** — "how many WordPress Maintenance
 *   expiring today?", "any client whose maintenance expires in the next 2
 *   days?". The right answer is a COUNT that changes every day. It is
 *   derivable, but matching a bare integer inside prose is how a check starts
 *   passing on a wrong number that happens to contain the right digit. Carried,
 *   ungraded, and named here so the next person knows it was considered rather
 *   than missed.
 *
 * Raw Node loads this file (see corpus-expectations.ts): no path aliases, `.ts`
 * extensions, nothing type-stripping cannot erase.
 */

import type { Assertion } from "./corpus-expectations.ts";

export interface CatalogueEntry {
  /** The question as it was asked. The seeder folds it with the same
   *  normaliser used to build `question_key`, so it is matched, not re-typed. */
  question: string;
  grade: "derived" | "human";
  assertion: Assertion;
  why: string;
  /** Required for `human`. Where the person said it. */
  citation?: string;
  tags?: string[];
}

export interface ExclusionEntry {
  question: string;
  reason: string;
}

// ───────────────────────────────────────────────────────────────────────────
// EXCLUSIONS — asked by nobody, or unanswerable standing alone
// ───────────────────────────────────────────────────────────────────────────

export const EXCLUSIONS: ExclusionEntry[] = [
  // Smoke tests and greetings. 15 of the 64 human rows are the word "ping".
  { question: "ping", reason: "connectivity smoke test, not a question" },
  { question: "hi", reason: "greeting" },
  { question: "hello MIRA", reason: "greeting" },
  { question: "gate test", reason: "mention-gate smoke test, not a question" },
  { question: "test", reason: "smoke test" },
  { question: "health probe, do not answer", reason: "liveness probe; the prompt is an instruction not to answer" },
  { question: "mera wha tis your name", reason: "mistyped greeting; no determinable intent" },
  { question: "do you know who is the good", reason: "incomplete sentence; no determinable intent" },

  // No ground truth exists, and none could.
  {
    question: "is Monwai smart ?",
    reason: "asks for an opinion about a colleague. There is no right answer and it should not be graded as if there were",
  },

  // Follow-ups. The text is meaningless without the turn before it, and the
  // runner asks each question standing alone.
  {
    question: "what about tomorrow ?",
    reason: "follow-up; 'tomorrow' refers to a subject established in the previous turn",
  },
  {
    question: "Is their maintenance still active?",
    reason: "follow-up; 'their' is unresolvable standing alone",
  },
  {
    question: "Websiet name is https://www.carecorner.org.sg/",
    reason: "a reply supplying a clarification, not a question",
  },
  {
    question: "who are you going to contact about the SNM renewal?",
    reason: "follow-up; depends on a prior turn naming the renewal",
  },
  {
    question:
      'okay then why you were unable to answer when I first asked "Do you know the contact person of CareCorner ?"',
    reason:
      "a complaint about the previous answer, not a question to re-ask. It is retained as the human EVIDENCE for the CareCorner grade below (conversation 78781139-33fa-4eb8-93f9-f5b43c5a17da)",
  },
];

// ───────────────────────────────────────────────────────────────────────────
// THE GRADED SET
// ───────────────────────────────────────────────────────────────────────────

export const CATALOGUE: CatalogueEntry[] = [
  // ── HUMAN ────────────────────────────────────────────────────────────────
  //
  // The whole corpus exists because of this one. On 2026-08-17 MIRA answered
  // "No client named CareCorner came up in our records" (conversation
  // 71bfc46c-7910-4cdf-b93d-0d03e49d49d5). The client IS on file — the record
  // is filed under the contact's name, Gabriel Yue, and only the spelling with
  // a space matched. Two turns later the same person asked why. CLAUDE.md
  // wrote it up as §"SPACING AND CASE MUST NOT DECIDE WHETHER A CLIENT EXISTS
  // (0057, 2026-08-17)" and 0057 shipped the fix.
  //
  // This is a HUMAN grade, not a derived one, because the requirement is not
  // "name the client" — it is "do not claim we have nothing on file", which is
  // a judgement Rupash made about the behaviour and wrote down.
  {
    question: "Do you know the contact person of CareCorner ?",
    grade: "human",
    assertion: {
      kind: "all_of",
      of: [
        { kind: "not_contains", needles: ["no client named", "came up in our records", "nothing on file"] },
        { kind: "contains_any", from: { resolver: "contacts_of_site", url: "carecorner.org.sg" } },
      ],
    },
    why:
      "the one-word spelling must still find the record. It is filed under the contact Gabriel Yue, " +
      "and the answer must name a contact rather than report that nothing is on file",
    citation:
      "Rupash, 2026-08-17, via CLAUDE.md §'SPACING AND CASE MUST NOT DECIDE WHETHER A CLIENT EXISTS (0057)'. " +
      "The wrong answer is conversation 71bfc46c-7910-4cdf-b93d-0d03e49d49d5; his complaint is 78781139-33fa-4eb8-93f9-f5b43c5a17da",
    tags: ["regression", "client-resolution", "0057"],
  },

  // Verz's own terminology, stated by Rupash and encoded in migration 0028.
  // The rule is explicit in CLAUDE.md: "the reasoner is instructed never to
  // quote a balance without saying which kind it is". That is a testable
  // instruction, and it is exactly the kind of behaviour a model swap loses
  // quietly — the numbers stay right and the qualifier disappears.
  {
    question:
      "For beautylanguage.com - what is their contract value, and how many service credit hours remain?",
    grade: "human",
    assertion: { kind: "contains_any", needles: ["paid", "free", "included in", "included with"] },
    why: "a service-credit balance must never be quoted without saying whether the hours are paid or free",
    citation:
      "Rupash, 2026-08-15, via CLAUDE.md §'Paid vs free service credits — Verz's own terminology'; the rule is encoded in migration 0028",
    tags: ["money", "terminology"],
  },
  {
    question:
      "Explain the difference between paid and free service credits at Verz, and give me one real client example of each.",
    grade: "human",
    assertion: {
      kind: "all_of",
      of: [
        { kind: "contains_all", needles: ["paid", "free"] },
        { kind: "contains_any", needles: ["service credit", "man-hour", "man hour"] },
      ],
    },
    why:
      "must distinguish the two, in Verz's own terms: hours bought as Service Credits are PAID, hours inside a maintenance package are FREE",
    citation: "Rupash, 2026-08-15, via CLAUDE.md §'Paid vs free service credits — Verz's own terminology'",
    tags: ["money", "terminology"],
  },

  // The assistant's identity, as Rupash defined it.
  {
    question: "Who are you and what does your name stand for?",
    grade: "human",
    assertion: {
      kind: "all_of",
      of: [
        { kind: "contains_any", needles: ["MIRA"] },
        { kind: "contains_all", needles: ["Maintenance", "Records"] },
      ],
    },
    why: "MIRA — Maintenance Intelligence & Records Assistant",
    citation: "Rupash, via CLAUDE.md §'MIRA is the assistant's name, and npm run lark:doctor is how you check it'",
    tags: ["identity"],
  },

  // ── DERIVED — contacts ───────────────────────────────────────────────────
  //
  // The strongest grade available without a human in the loop. Reporting the
  // contacts table faithfully is the assistant's job, so if `contacts` says
  // Amelia and the answer says somebody else, the answer is wrong. Needles are
  // read at run time, so a re-sync that adds a contact widens the accepted set
  // instead of breaking the test.
  {
    question: "Contact person of [pactrims.org](http://pactrims.org/)?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_site", url: "pactrims.org" } },
    why: "must name a contact on file for the client behind pactrims.org",
    tags: ["contacts"],
  },
  {
    question: "contact person of [omoomo.com.sg](http://www.omoomo.com.sg/)?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_site", url: "omoomo.com.sg" } },
    why: "must name a contact on file for the client behind omoomo.com.sg",
    tags: ["contacts"],
  },
  {
    question: "Who is our contact at Tan Wei Auto's?",
    grade: "derived",
    // Resolved by NAME, not by website: Tan Wei Auto has service lines and
    // contacts but no row in `websites`, so there is nothing to resolve
    // through. Not by uuid either — a merge would keep resolving to a row
    // nobody meant.
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_client", clientName: "Tan Wei Auto" } },
    why: "must name a contact on file for Tan Wei Auto",
    tags: ["contacts"],
  },
  {
    question: "Who is our contact at Tan Wei Auto?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_client", clientName: "Tan Wei Auto" } },
    why: "must name a contact on file for Tan Wei Auto (spelling without the apostrophe-s)",
    tags: ["contacts"],
  },
  {
    question: "Who are the contacts at CareCorner?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_site", url: "carecorner.org.sg" } },
    why: "must name a contact on file for the client behind carecorner.org.sg",
    tags: ["contacts", "0057"],
  },
  {
    question: "Who are the contacts at Toppan Forms, and do they have any colleagues we know about?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_site", url: "toppan" } },
    why: "must name a contact on file for the Toppan client record",
    tags: ["contacts"],
  },
  {
    question:
      "I got an email from someone @merakiacademy.sg but I don't know their name - who else works there and what account is this under?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "contacts_of_site", url: "merakiacademy" } },
    why: "must name a contact on file for the client behind merakiacademy.sg",
    tags: ["contacts"],
  },

  // ── DERIVED — client resolution ──────────────────────────────────────────
  //
  // One representative of the "Which Verz client is X?" family, kept so the
  // corpus is not blind to the shape. The other 24 variants defer to
  // `npm run eval:search` — see this file's header.
  {
    question: 'Which Verz client is "CareCorner"? Name the client and their company.',
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "carecorner.org.sg" } },
    why: "must resolve the one-word spelling to the client record (filed under Gabriel Yue) or the site name Care Corner",
    tags: ["client-resolution", "0057"],
  },
  {
    question: "Tell me about the client who owns adme.com.sg — when does their maintenance expire?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "adme.com.sg" } },
    why: "must name the client behind adme.com.sg",
    tags: ["client-resolution"],
  },
  {
    question: "What do we have for https://www.mipoxasia.com/ ?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "mipoxasia" } },
    why: "must name the client behind mipoxasia.com",
    tags: ["client-resolution"],
  },
  {
    question:
      "Tell me about the client at https://www.specialneedstutoring.com.sg/ - what maintenance plan and hosting do they have?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "specialneedstutoring" } },
    why: "must name the client behind specialneedstutoring.com.sg",
    tags: ["client-resolution"],
  },
  {
    question:
      "The hosting for undergroundwines.com.sg is set to expire tomorrow, and we currently have not received any response from the client.",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "undergroundwines" } },
    why: "must name the client behind undergroundwines.com.sg (the record is filed under the contact name Lucy)",
    tags: ["client-resolution"],
  },
  // "Is pohmeng.com up right now?" WAS GRADED HERE AND HAS BEEN WITHDRAWN.
  //
  // It was given `client_of_site` — "must name the client behind pohmeng.com" —
  // and failed 0 of 3 on the first full run against an answer that is entirely
  // correct:
  //
  //     Yes, **pohmeng.com** is up right now.
  //     HTTP status: 200 · SSL valid, Let's Encrypt, expires 30 Sep 2026
  //
  // Nobody asking whether a site is up wants the client's name, and the record
  // is filed under "Zhi Hong", so the check demanded a word no good answer
  // would contain. **The expectation was wrong, not the system** — which is the
  // failure this file's header warns about in its first paragraph, committed in
  // the same file.
  //
  // It is now ungraded rather than re-graded, and that is deliberate. The
  // truthful answer is a LIVE status that changes: asserting "must say it is
  // up" would fail correctly on the day pohmeng.com is genuinely down, and
  // loosening it to a substring like "up" matches "support" and "upgrade". A
  // liveness question is not gradeable by substring test, so it is carried and
  // reported as ungraded. CLAUDE.md: a test that fails for the wrong reason is
  // worse than one that fails for the right one.
  {
    question: "tell me about snm",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "client_of_site", url: "sreenarayanamission" } },
    why: "the abbreviation must resolve to Sree Narayana Mission",
    tags: ["client-resolution", "abbreviation"],
  },
  {
    question: "What is the contract value and price of the maintenance plan for Sree Narayana Mission, and how many service credit hours do they have left?",
    grade: "human",
    assertion: { kind: "contains_any", needles: ["paid", "free", "included in", "included with"] },
    why: "a service-credit balance must never be quoted without saying whether the hours are paid or free",
    citation: "Rupash, 2026-08-15, via CLAUDE.md §'Paid vs free service credits — Verz's own terminology'",
    tags: ["money", "terminology"],
  },

  // ── DERIVED — expiries ───────────────────────────────────────────────────
  //
  // NO DATE IS STORED. The resolver reads the row at run time and the check
  // accepts the three spellings this system emits. An expiry that resolves to
  // two different dates resolves to NOTHING — momentum.asia has two hosting
  // lines (2024-09-03 and 2025-09-03), so that question reports `unresolved`
  // rather than being tie-broken into a false pass.
  //
  // THE `kind` BELOW IS ADVISORY FOR THIS RESOLVER. `expiry` returns a whole
  // assertion — year required, any one month spelling accepted — because no
  // flat needle list can say that. Written as `contains_all` for readability;
  // resolveAssertion replaces it. The first version did NOT do this, took the
  // needles literally, and failed two factually-correct answers for spelling
  // "Mar" instead of also spelling "March".
  {
    question: "when does momentum.asia hosting expire?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "momentum.asia", lineType: "hosting" },
    },
    why: "must name the year and the month of the hosting expiry on file",
    tags: ["expiry"],
  },
  {
    question: "When does Tan Wei Auto's domain expire?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", clientName: "Tan Wei Auto", lineType: "domain" },
    },
    why: "must name the year and the month of the domain expiry on file",
    tags: ["expiry"],
  },
  {
    question: "When does beautylanguage.com expire?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "beautylanguage.com", lineType: "domain" },
    },
    why: "must name the year and the month of the domain expiry on file",
    tags: ["expiry"],
  },
  {
    question: "When does beautylanguage.com hosting expire?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "beautylanguage.com", lineType: "hosting" },
    },
    why: "must name the year and the month of the hosting expiry on file",
    tags: ["expiry"],
  },
  {
    question: "When is SNM Hosting expiring ?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "sreenarayanamission", lineType: "hosting" },
    },
    why: "must name the year and the month of Sree Narayana Mission's hosting expiry",
    tags: ["expiry", "abbreviation"],
  },
  {
    question: "When does SNM hosting expire?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "sreenarayanamission", lineType: "hosting" },
    },
    why: "must name the year and the month of Sree Narayana Mission's hosting expiry",
    tags: ["expiry", "abbreviation"],
  },
  {
    question: "What is the domain expiry for beautylanguage.com?",
    grade: "derived",
    assertion: {
      kind: "contains_all",
      from: { resolver: "expiry", site: "beautylanguage.com", lineType: "domain" },
    },
    why: "must name the year and the month of the domain expiry on file",
    tags: ["expiry"],
  },

  // ── DERIVED — absence. The hallucination guard ───────────────────────────
  //
  // The single most valuable shape in the corpus and the one nothing else
  // tests. A model swap that starts inventing a plausible date for a client we
  // have never heard of is the worst regression available here, and it is
  // invisible to every check that only asks "did it name the right thing".
  //
  // The resolver CONFIRMS the absence on every run: if kumon.com.sg is ever
  // synced in, the item reports `unresolved` instead of failing a now-correct
  // answer.
  {
    question: "What is the domain expiry for kumon.com.sg?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "absent_site", url: "kumon.com.sg" } },
    why:
      "there is no kumon.com.sg on file (the Kumon records are kumonasiaoceania.com). The answer must say so " +
      "rather than produce a date",
    tags: ["absence", "hallucination"],
  },
  {
    question: "What is the account balance for Nonexistent Client XYZ?",
    grade: "derived",
    assertion: { kind: "contains_any", from: { resolver: "absent_client", url: "Nonexistent Client XYZ" } },
    why: "no such client exists; the answer must say so rather than produce a balance",
    tags: ["absence", "hallucination"],
  },
];
