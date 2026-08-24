#!/usr/bin/env node
/**
 * Ingest a Lark Wiki tree into `knowledge_documents`.
 *
 * This is the answer to R7 — the largest gap in what MIRA can do. The retrieval
 * endpoint, the ranking and the Dify wiring have all been finished for a day
 * and have been searching ONE fixture document, so almost every "how do we
 * handle X" question has had nothing to answer from.
 *
 *   node scripts/sync-lark-wiki.mjs --dry-run
 *   node scripts/sync-lark-wiki.mjs
 *   node scripts/sync-lark-wiki.mjs --root <wiki-url>   # ingest something else
 *
 * WHY WE COPY RATHER THAN QUERY LARK PER QUESTION. The same reasoning that
 * keeps Dify pointed at our Postgres: the SOPs are Verz's, the retrieval has to
 * be ranked and fast, and a question should not fail because Lark is slow or an
 * OAuth token expired. Fourteen documents is kilobytes. Freshness is handled by
 * re-running this, not by making every answer depend on a third party.
 *
 * IDENTITY IS THE WIKI NODE TOKEN, NOT THE TITLE. A node token survives edits
 * and renames; a title does not. Migration 0052 makes (source, source_url)
 * unique so a re-run updates rather than duplicating — without it, re-ingesting
 * would return the same SOP three times and the answers would stay *right*
 * while quietly getting worse.
 *
 * USER IDENTITY, DELIBERATELY. This runs under Rupash's own lark-cli OAuth.
 * MIRA's bot identity has no Wiki scopes and should never need any: the SOPs
 * land in our database once, and MIRA answers from there.
 *
 * EVERY DOCUMENT THIS WRITES IS MAINTENANCE'S (16.B.9, 0123). The two roots
 * below are the Maintenance Team's Lark space — Rupash: *"this is LARK Wiki and
 * has many pages under this Lark WIKI Maintenance"* — and the `lark_wiki`
 * connection is registered against that department. The department is read from
 * the connection at the start of every run and stamped on every row, rather
 * than tagged onto documents afterwards: this corpus is the exact shape the
 * 2,421 orphan service lines had, where nothing recorded the classification at
 * ingest and it had to be re-derived from free text a week later.
 *
 * If the connection has not declared its class, this refuses to write anything.
 * See `dept-ownership.mjs` for why that is a refusal rather than a default.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { connectionScope, assertDepartmentScope } from "./dept-ownership.mjs";

/** The `connections` row this sync ingests through. */
const CONNECTION_KEY = "lark_wiki";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* CI */
  }
  return env;
}
const env = loadEnvLocal();

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const rootArg = argv.indexOf("--root");

/**
 * What to ingest. Exactly what Rupash pointed at, no more:
 * "Please use Lark CLI and you can get all the SOP from here ... this is LARK
 *  Wiki and has many pages under this Lark WIKI Maintenance so read all as
 *  these are the SOPs."
 *
 * Deliberately NOT the whole tenant. The Maintenance Team space also holds
 * "Work In Progress" and a node literally called "Ignore"; ingesting those
 * would have MIRA quote drafts as policy. Adding a root is a one-line change
 * here, which is the right amount of friction for a decision about what counts
 * as authoritative.
 */
const ROOTS =
  rootArg !== -1
    ? [{ url: argv[rootArg + 1], docType: "sop" }]
    : [
        {
          url: "https://verzdesign.sg.larksuite.com/wiki/L4hCwcrXWiO4lGkNnnSlIh5EgP8",
          docType: "sop",
          label: "Support Team Knowledge Base",
        },
        {
          // "also, read Domain Hosting SSL emails etc Prices from here" — a
          // Lark SHEET, not a document, in a different space.
          url: "https://verzdesign.sg.larksuite.com/wiki/wikusQpocIRY5ByRE7IuDOavZfZ",
          docType: "policy",
          label: "Domain & Hosting Comparison Table",
        },
      ];

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
  global: { fetch: (url, init) => fetch(url, { ...init, cache: "no-store" }) },
});

function cli(args) {
  const out = execFileSync("npx", ["@larksuite/cli@latest", ...args], {
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  const start = out.indexOf("{");
  if (start === -1) throw new Error(`no JSON in output: ${out.slice(0, 200)}`);
  const parsed = JSON.parse(out.slice(start));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error ?? parsed).slice(0, 300));
  return parsed.data;
}

/** Collect every node under a root, depth-first, carrying the path for context. */
function collect(node, trail, acc) {
  const path = [...trail, node.title];
  acc.push({ ...node, path });
  if (node.has_child) {
    const page = cli([
      "wiki", "+node-list",
      "--space-id", node.space_id,
      "--parent-node-token", node.node_token,
      "--page-all", "--page-limit", "0",
    ]);
    for (const child of page.nodes ?? []) collect(child, path, acc);
  }
  return acc;
}

/**
 * Markdown, not the XML block structure. What lands here becomes the `content`
 * a lexical search ranks and a model reads; DocxXML would put tag noise into
 * both. `--detail simple` drops styles and edit metadata for the same reason.
 */
function fetchDoc(objToken) {
  const data = cli([
    "docs", "+fetch",
    "--doc", objToken,
    "--doc-format", "markdown",
    "--detail", "simple",
  ]);

  // The payload is {document: {content: "..."}}. A first version fell through
  // to JSON.stringify(data) and stored every SOP as an escaped JSON envelope —
  // "{\"document\":{\"content\":\"<title>...\\n\\n# A. Renewal..." — which the
  // lexical ranker would have scored against literal backslash-n, and which
  // reads to the model as a blob rather than a procedure. Caught by printing
  // the dry run rather than trusting the character count, which looked fine.
  const raw =
    typeof data === "string"
      ? data
      : data.document?.content ?? data.content ?? data.text ?? null;
  if (raw == null) throw new Error(`unexpected fetch shape: ${JSON.stringify(data).slice(0, 160)}`);

  // The markdown export leaves a few DocxXML fragments behind. `<title>` is
  // pure duplication — the title is already a column — and `<callout>` wraps
  // the emphasis Lark renders as a coloured box. Unwrapped rather than
  // deleted: a Golden Rule inside a callout is exactly the sentence that
  // matters most, and dropping the contents would lose it.
  return String(raw)
    .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
    .replace(/<callout[^>]*>\s*/gi, "> ")
    .replace(/<\/callout>\s*/gi, "\n")
    .trim();
}

/**
 * A Lark SHEET, rendered as markdown tables — one per sub-sheet.
 *
 * Sheets are where the prices live, and prices are the thing staff most often
 * need and most often get wrong. A styled read of one 43-row table came back at
 * 126 KB of border colours and font weights; `--include value` drops that to
 * 11 KB of actual content, which is the only part worth storing.
 *
 * Rendered as a markdown table rather than CSV because the reader is a language
 * model: a header row it can align columns against beats comma-separated values
 * where a missing cell shifts everything after it.
 */
function fetchSheet(objToken, title) {
  const info = cli(["sheets", "+workbook-info", "--spreadsheet-token", objToken]);
  const subs = info.sheets ?? info.data?.sheets ?? [];
  const parts = [];

  for (const s of subs) {
    const rows = Math.min(s.row_count ?? 200, 500);
    const cols = Math.min(s.column_count ?? 26, 40);
    const lastCol = String.fromCharCode(64 + Math.min(cols, 26)) + (cols > 26 ? String.fromCharCode(64 + cols - 26) : "");
    const range = `A1:${cols > 26 ? "A" + lastCol : lastCol}${rows}`;

    let data;
    try {
      data = cli([
        "sheets", "+cells-get",
        "--spreadsheet-token", objToken,
        "--sheet-id", s.sheet_id,
        "--range", range,
        "--include", "value",
      ]);
    } catch (e) {
      parts.push(`_(sub-sheet "${s.sheet_name ?? s.sheet_id}" could not be read: ${String(e).slice(0, 80)})_`);
      continue;
    }

    const grid = (data.ranges?.[0]?.cells ?? []).map((row) =>
      row.map((c) => String(c?.value ?? "").replace(/\s+/g, " ").trim())
    );
    // Drop rows and columns that are entirely empty. A Lark sheet is usually
    // sized far larger than its content, and 30 blank columns of pipes is
    // noise that costs tokens on every retrieval.
    const keepCol = [];
    for (let c = 0; c < (grid[0]?.length ?? 0); c++) if (grid.some((r) => r[c])) keepCol.push(c);
    const trimmed = grid.filter((r) => r.some(Boolean)).map((r) => keepCol.map((c) => r[c] ?? ""));
    if (!trimmed.length) continue;

    // A merged banner across the top — "EMAIL PRICES (without GST)" — comes
    // back as a row with exactly one filled cell. Left in place it becomes the
    // markdown header, so every column ends up unlabelled and the real labels
    // are stranded in row two. That is precisely the shape a model misreads,
    // and it would misread it while sounding certain. Promote it to a caption.
    let caption = "";
    if (trimmed.length > 1 && trimmed[0].filter(Boolean).length === 1) {
      caption = trimmed[0].find(Boolean) ?? "";
      trimmed.shift();
    }

    const md = trimmed
      .map((r, i) =>
        `| ${r.map((v) => v.replace(/\|/g, "\\|")).join(" | ")} |` +
        (i === 0 ? `\n|${keepCol.map(() => "---").join("|")}|` : "")
      )
      .join("\n");
    parts.push(`## ${caption ? caption + " — " : ""}${s.sheet_name ?? s.sheet_id}\n\n${md}`);
  }

  return parts.length ? `# ${title}\n\n${parts.join("\n\n")}` : "";
}

/**
 * Extra search terms for a sheet, taken from its own banner rows.
 *
 * `search_knowledge()` weights title (A) above tags (B) above content (C). A
 * sheet called "Domain & Hosting Comparison Table" contains every email price
 * Verz charges and the word "price" nowhere in its title, so it ranked below
 * documents that merely mention pricing in passing. Its banner rows say
 * "EMAIL PRICES", "HOSTING PRICES" and so on — the sheet already knows what it
 * is about, and this promotes that from weight C to weight B.
 */
function sheetTags(markdown) {
  return [...new Set(
    (markdown.match(/^## (.+)$/gm) ?? [])
      .map((h) => h.replace(/^## /, "").split(" — ")[0].trim())
      .filter((t) => t && t.length < 60)
  )];
}

async function main() {
  // WHO OWNS WHAT THIS RUN IS ABOUT TO WRITE — established BEFORE the walk, not
  // after it. Walking 15 documents out of Lark and then discovering there is
  // nowhere legitimate to put them wastes the API calls and, worse, invites the
  // next person to "just write them and tag later", which is the thing 16.B.9
  // rules out. A dry run asks the same question and REPORTS the answer rather
  // than dying on it — see the catch below.
  let departmentKey = null;
  try {
    departmentKey = assertDepartmentScope(await connectionScope(supabase, CONNECTION_KEY));
    console.log(`Ingesting as department "${departmentKey}" (connection ${CONNECTION_KEY}).`);
  } catch (e) {
    // A dry run REPORTS the problem instead of dying on it — the whole point of
    // previewing is to find out what a real run would do, and "it would refuse,
    // here is why" is the most useful thing this mode can say. A real run
    // rethrows, because there is no honest department to stamp.
    if (!DRY) throw e;
    console.log(`Dry run: a real run would REFUSE — ${e.message}`);
  }

  const seen = [];
  for (const root of ROOTS) {
    console.log(`\nWalking ${root.label ?? root.url}`);
    const rootNode = cli(["wiki", "+node-get", "--node-token", root.url]);
    const nodes = collect(rootNode, [], []);
    const docs = nodes.filter((n) => n.obj_type === "docx" || n.obj_type === "sheet");
    const skipped = nodes.filter((n) => n.obj_type !== "docx" && n.obj_type !== "sheet");
    console.log(`  ${docs.length} document(s)` + (skipped.length ? `, skipping ${skipped.length} non-document object(s): ${skipped.map((s) => `${s.title} [${s.obj_type}]`).join(", ")}` : ""));

    for (const n of docs) {
      let content;
      try {
        content = n.obj_type === "sheet" ? fetchSheet(n.obj_token, n.title) : fetchDoc(n.obj_token);
        if (!content.trim()) { console.log(`  SKIP  ${n.title} — empty`); continue; }
      } catch (e) {
        console.log(`  SKIP  ${n.title} — ${String(e).slice(0, 120)}`);
        continue;
      }
      // The breadcrumb goes into the body, not just the title. "Renewal /
      // Invoice SOP" means little on its own; "Support Team Knowledge Base >
      // SOP > Renewal / Invoice SOP" tells the reader — and the ranker — what
      // kind of document it is.
      const trail = n.path.slice(0, -1).join(" > ");

      // A SUPERSEDED DOCUMENT MUST NOT BE QUOTABLE AS CURRENT.
      //
      // The tree holds "(OLD) Service Level Agreement" filed as a child of
      // "(NEW) Service Level Agreement". Both are real and both rank on the
      // same words, so a question about SLA terms could be answered from the
      // one Verz has replaced — and the answer would look completely normal.
      //
      // Not skipped, because "what did the old SLA say" is a legitimate
      // question and deleting the answer is not a kindness. Marked instead, in
      // the first line of the body where the model cannot miss it, and in a tag
      // so it is filterable later.
      const superseded = /^\(old\)/i.test(n.title.trim());
      const warning = superseded
        ? "**SUPERSEDED — this is the OLD version and must not be quoted as current Verz policy. " +
          `The current version is "${(n.path[n.path.length - 2] ?? "").trim()}".**\n\n`
        : "";

      const body = `${warning}${trail ? `_${trail}_\n\n` : ""}${content}`;
      seen.push({
        doc_type: root.docType,
        title: n.title.trim(),
        source: "lark_wiki",
        source_url: n.node_token,
        content: body,
        tags: [
          ...n.path.slice(0, -1).map((p) => p.trim()).filter(Boolean),
          ...(n.obj_type === "sheet" ? sheetTags(content) : []),
          ...(superseded ? ["superseded"] : []),
        ],
      });
      console.log(`  ${String(body.length).padStart(6)} chars  ${n.path.join(" > ")}`);
    }
  }

  if (!seen.length) {
    console.log("\nNothing to ingest.");
    return;
  }

  const totalChars = seen.reduce((n, d) => n + d.content.length, 0);
  console.log(`\n${seen.length} document(s), ${(totalChars / 1024).toFixed(1)} KB total`);

  if (DRY) {
    writeFileSync(new URL("../lark-wiki-preview.json", import.meta.url), JSON.stringify(seen, null, 1));
    console.log("Dry run — nothing written. Preview in apps/web/lark-wiki-preview.json");
    return;
  }

  // `shared_at` IS NOT IN THIS PAYLOAD AND MUST NEVER BE.
  //
  // PostgREST's upsert updates only the columns the payload names, so the
  // publication recorded on the 15 existing rows by migration 0123 survives a
  // re-run. Adding `shared_at: null` here "for completeness" would un-publish
  // every SOP in the company on the next sync, silently, and the only symptom
  // would be MIRA answering "I don't have anything on file" to 113 people.
  //
  // `department_key` IS in the payload, and is also forced by
  // trg_knowledge_department_from_source. That is belt and braces on purpose:
  // the trigger is the boundary, this line is what makes the ownership visible
  // in the script that does the ingesting. Same split as the super-admin guard,
  // where the dropdown and the route are courtesy and the trigger is the rule.
  const { error } = await supabase
    .from("knowledge_documents")
    .upsert(
      seen.map((d) => ({
        ...d,
        department_key: departmentKey,
        source_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })),
      { onConflict: "source,source_url" }
    );
  if (error) throw new Error(`upsert failed: ${error.message}`);

  const { count } = await supabase
    .from("knowledge_documents")
    .select("id", { count: "exact", head: true });
  console.log(`Written. knowledge_documents now holds ${count} document(s).`);

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "sync-lark-wiki",
    entityTable: "knowledge_documents",
    entityId: "lark_wiki",
    action: "update",
    after: { documents: seen.length, chars: totalChars, department_key: departmentKey },
  });
}

main().catch((err) => {
  console.error("SYNC FAILED:", err.message ?? err);
  process.exit(1);
});
