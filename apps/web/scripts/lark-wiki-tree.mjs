#!/usr/bin/env node
/**
 * Walk a Lark Wiki tree and print it. Read-only, no database writes.
 *
 * Exists separately from the ingester because "what is actually in there" and
 * "put it in the Brain" are different questions, and the first one should be
 * answerable without touching anything. Run this before an ingest to see the
 * scale, and after a structure change to see what moved.
 *
 *   node scripts/lark-wiki-tree.mjs <wiki-url-or-node-token>
 *
 * Goes through lark-cli under USER identity — MIRA's bot identity has no wiki
 * scopes and deliberately never will: the SOPs are read once into our own
 * database, and MIRA answers from there rather than hitting Lark per question.
 */
import { execFileSync } from "node:child_process";

const arg = process.argv[2];
if (!arg) {
  console.error("usage: node scripts/lark-wiki-tree.mjs <wiki-url-or-node-token>");
  process.exit(1);
}

/** lark-cli returns JSON on stdout; anything else is a failure worth seeing. */
function cli(args) {
  const out = execFileSync("npx", ["@larksuite/cli@latest", ...args], {
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  // The CLI prints a human line ("Found 3 node(s)") before the JSON body.
  const start = out.indexOf("{");
  if (start === -1) throw new Error(`no JSON in output: ${out.slice(0, 200)}`);
  const parsed = JSON.parse(out.slice(start));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error ?? parsed).slice(0, 300));
  return parsed.data;
}

const root = cli(["wiki", "+node-get", "--node-token", arg]);
console.log(`SPACE ${root.space_id}`);

let docs = 0;
let other = 0;

function walk(node, depth) {
  const pad = "  ".repeat(depth);
  const kind = node.obj_type === "docx" ? "" : ` [${node.obj_type}]`;
  console.log(`${pad}${node.title}${kind}`);
  if (node.obj_type === "docx") docs++;
  else other++;

  if (!node.has_child) return;
  const page = cli([
    "wiki",
    "+node-list",
    "--space-id",
    node.space_id,
    "--parent-node-token",
    node.node_token,
    "--page-all",
    "--page-limit",
    "0",
  ]);
  for (const child of page.nodes ?? []) walk(child, depth + 1);
}

walk(root, 0);
console.log(`\n${docs} document(s), ${other} other object(s)`);
