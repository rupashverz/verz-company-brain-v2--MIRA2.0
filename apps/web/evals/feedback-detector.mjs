#!/usr/bin/env node
/**
 * The Lark feedback detector, and the false positive it must never produce.
 *
 * A bare "wrong" in a Lark chat is a rating on MIRA's last answer. "the hosting
 * record is wrong" is a QUESTION about a client, and reading it as a downvote
 * would swallow a real request in silence — the person gets a cheerful "noted!"
 * instead of an answer, and never finds out why.
 *
 * That is the whole risk in this feature, so it gets a test rather than a
 * comment. Pure function, no network, no database: runs in milliseconds and
 * there is no excuse for not running it.
 *
 *   node evals/feedback-detector.mjs
 */
import { detectFeedback } from "../lib/brain/feedback.ts";

const CASES = [
  // --- must be read as feedback -------------------------------------------
  ["👍", 1],
  ["👎", -1],
  ["👍🏽", 1],
  ["thanks", 1],
  ["Thanks!", 1],
  ["THANK YOU", 1],
  ["perfect", 1],
  ["spot on", 1],
  ["wrong", -1],
  ["Wrong.", -1],
  ["incorrect", -1],
  ["not helpful", -1],
  ["that's wrong", -1],
  ["thats wrong", -1],

  // --- must NOT be read as feedback: these are real questions -------------
  // Each of these contains a feedback word. A keyword search would misread
  // every one of them, and the person would get an acknowledgement instead of
  // an answer.
  ["the hosting record is wrong", null],
  ["Is the expiry date wrong for beautylanguage.com?", null],
  ["why is the SSL date incorrect", null],
  ["thanks — now can you check ucommune too", null],
  ["that's wrong for ABC, what about XYZ?", null],
  ["which clients have wrong contact details", null],
  ["no", null], // too ambiguous to act on; falls through to a question
  ["yes", null],
  ["", null],
  ["   ", null],
  // A long message is not a rating even if it ends in a feedback word.
  ["I asked about free service credits and you gave me the paid ones, wrong", null],
];

let failures = 0;
for (const [input, expected] of CASES) {
  const got = detectFeedback(input);
  const ok = got === expected;
  if (!ok) failures++;
  const label = expected === null ? "question" : expected === 1 ? "positive" : "negative";
  const gotLabel = got === null ? "question" : got === 1 ? "positive" : "negative";
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${JSON.stringify(input).padEnd(56)} expected ${label}` +
      (ok ? "" : `, got ${gotLabel}`)
  );
}

console.log(`\n${CASES.length - failures}/${CASES.length} passed`);
if (failures) process.exit(1);
