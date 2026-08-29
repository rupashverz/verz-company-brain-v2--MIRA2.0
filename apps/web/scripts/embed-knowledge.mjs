#!/usr/bin/env node
/**
 * Phase G — chunk and embed the knowledge corpus.
 *
 *   npm run embed:knowledge          # only what changed
 *   npm run embed:knowledge -- --all # re-embed everything
 *   npm run embed:knowledge -- --dry # chunk and report, spend nothing
 *
 * A thin front end. The work lives in `embed-lib.mjs` because
 * `sync-lark-wiki.mjs` calls it too — the sync is what CHANGES a document, so
 * it is what should re-embed one, and two copies of the chunking rules would
 * drift into disagreeing about what a chunk is.
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";
import { embedCorpus } from "./embed-lib.mjs";

const env = loadEnvLocal();

// CLAUDE.md: every script that writes to a database asserts its target first.
// The confinement hook governs tool calls, not a node process.
const ref = String(env.NEXT_PUBLIC_SUPABASE_URL ?? "").match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: not v2 (resolved project ref: ${ref ?? "none"})`);
  process.exit(2);
}

const result = await embedCorpus({
  sb: v2Client(env),
  env,
  all: process.argv.includes("--all"),
  dry: process.argv.includes("--dry"),
});
if (!result.ok) process.exitCode = 1;
