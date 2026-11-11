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
 *
 * EVERY DOCUMENT IS SCANNED FOR CREDENTIALS AND PII ON THE WAY IN (16.B.2,
 * 0127). It is not decoration: the first run of `scripts/pii-measure.mjs` found
 * the shared UptimeRobot account password in plaintext in the "Maintenance
 * Report" SOP, in a table `search_knowledge()` returns whole with no field-level
 * gating. A credential is redacted before the row is written AND the run then
 * fails loudly, because cleaning our copy does not rotate the key. A personal
 * identifier is recorded and left alone. `lib/brain/pii-scan.ts` argues both.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { writeAuditLog } from "./audit-log.mjs";
import { recordRun, claimSyncOrExit, releaseSyncSlot } from "./record-run.mjs";
import { larkIdentityArgs, isBotIdentity, larkCliError } from "./lark-identity.mjs";
import { connectionScope, assertDepartmentScope } from "./dept-ownership.mjs";
import {
  scanDocument,
  assertNoSecrets,
  piiMode,
  PII_SCANNER_VERSION,
} from "../lib/brain/pii-scan.ts";

/**
 * Run as the APP rather than as a person. Set by the nightly workflow only.
 *
 * Default off, so this file behaves on a laptop exactly as it did before the
 * automation work — user identity, Rupash's own OAuth. See
 * scripts/lark-identity.mjs for why the switch is an explicit variable and
 * not `LARK_CLI_PROFILE` (which `.env.local` also sets, and which therefore
 * flipped identity on a laptop the one time it was used as the switch).
 *
 * Read from `process.env` rather than the merged `env`, deliberately: this
 * is a property of HOW the script was invoked, not a credential, and it must
 * not become settable by a stray line in `.env.local`.
 */
const WIKI_AS_BOT = process.env.LARK_WIKI_AS_BOT === "1";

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
  // IDENTITY IS APPENDED HERE, ONCE, rather than at the three call sites.
  // Missing it on one call is not a visible bug: that call would silently use
  // a different identity from its neighbours, and under CI's bot profile the
  // user session simply does not exist, so it would fail on whichever call
  // was forgotten — a permission error that looks like a scope problem and is
  // a plumbing one. See scripts/lark-identity.mjs.
  // ── THE CLI'S OWN ANSWER SURVIVES A NON-ZERO EXIT ────────────────────
  //
  // execFileSync throws on a non-zero exit, and its message is the COMMAND
  // it ran. lark-cli, meanwhile, prints a perfectly good JSON explanation on
  // stdout and then exits 1 -- so the explanation was being thrown away and
  // the sync reported its own command line back at us.
  //
  // On 2026-09-10 that cost a night: the wiki sync failed, the 06:30 report
  // said `Command failed: npx @larksuite/cli@latest wiki +node-list ...`,
  // and the actual reason -- `code 20008, The user does not exist` -- was
  // sitting in the discarded stdout. A failure that cannot say why is a
  // failure somebody has to reproduce before they can even start.
  // ── A RATE LIMIT IS RETRIED HERE, AND NOTHING ELSE IS ────────────────
  //
  // On 2026-11-11 a run died on the very first `wiki +node-list` with
  // `rate_limit, code 429, retryable: true` -- the tenant token endpoint was
  // busy because several workflows had been dispatched at once -- and the
  // whole sync was lost over a condition Lark itself labels retryable. This
  // is the one place every call passes through (the tree walk has no retry
  // of its own), so the wait is here. It is synchronous because `collect`
  // recurses synchronously. Any other failure still throws on the first try:
  // retrying a scope or permission error only delays the real message.
  const RATE_LIMIT_ATTEMPTS = 5;
  let out;
  for (let attempt = 1; ; attempt++) {
    try {
      out = execFileSync("npx", ["@larksuite/cli@latest", ...args, ...larkIdentityArgs(env, { requireBot: WIKI_AS_BOT })], {
        encoding: "utf8",
        shell: true,
        maxBuffer: 64 * 1024 * 1024,
      });
      break;
    } catch (err) {
      const wrapped = larkCliError(err, args);
      const limited = /rate_limit|"code":\s*429/.test(wrapped.message);
      if (!limited || attempt >= RATE_LIMIT_ATTEMPTS) throw wrapped;
      // 5s, 10s, 20s, 40s plus up to 2s of jitter, so a second sync that was
      // refused at the same moment does not come back at the same moment.
      const waitMs = 5000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 2000);
      console.log(`  Lark rate limit (attempt ${attempt}/${RATE_LIMIT_ATTEMPTS}), waiting ${Math.round(waitMs / 1000)}s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
  const start = out.indexOf("{");
  if (start === -1) throw new Error(`no JSON in output: ${out.slice(0, 200)}`);
  const parsed = JSON.parse(out.slice(start));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error ?? parsed).slice(0, 300));
  return parsed.data;
}

/**
 * Three attempts at one lark-cli call, with widening waits.
 *
 * Deliberately narrow: it wraps a SINGLE document fetch, not the whole walk,
 * so a retry costs one request rather than re-reading the tree. The last
 * error is re-thrown unchanged, so a document that truly cannot be read still
 * reaches `unreadable` with its real reason.
 */
async function withRetry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return fn();
    } catch (err) {
      last = err;
      if (i < attempts - 1) {
        console.log(`  retrying (${i + 1}/${attempts - 1}) — ${String(err.message ?? err).slice(0, 90)}`);
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      }
    }
  }
  throw last;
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

  // ── ONE RUN AT A TIME (0196, roadmap 2.4.5.3) ──────────────────────────
  // Taken in the SCRIPT, because the script is the one thing both callers run
  // — cron invokes this file directly, and the console's "run now" enqueues a
  // job whose handler invokes this same file. Skipped on a dry run, which
  // writes nothing and is the one command anybody reaches for while a sync is
  // misbehaving. Fails open; see acquireSyncSlot.
  if (!DRY) await claimSyncOrExit("lark_wiki");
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

  // THE SCAN MODE, RESOLVED ONCE PER RUN, FROM THE TABLE THE CONSOLE EDITS.
  //
  // The settings row is the authority; the env var is the floor for a machine
  // that has no database yet; the code default is `enforce`. An unrecognised
  // value reads as `enforce` and never as `off` — `piiMode` enforces that, the
  // same shape as `dm_policy` reading an unknown value as `allowlist`.
  //
  // A MISSING ROW IS NOT AN ERROR (0127 may not be applied yet on a fresh
  // clone) but a FAILING QUERY IS. PostgREST returns an error rather than a
  // partial result, and an unchecked error here would silently mean "off".
  let modeRaw = env.BRAIN_PII_SCAN ?? null;
  {
    const { data, error: sErr } = await supabase
      .from("settings")
      .select("value")
      .eq("key", "BRAIN_PII_SCAN")
      .maybeSingle();
    if (sErr && sErr.code !== "PGRST116") throw new Error(`read BRAIN_PII_SCAN: ${sErr.message}`);
    if (data?.value != null) modeRaw = data.value;
  }
  const MODE = piiMode(modeRaw);
  console.log(`PII scan: ${MODE} (scanner ${PII_SCANNER_VERSION})`);

  /** Documents whose SOURCE holds a credential. The run fails on these. */
  const credentialDocs = [];

  const seen = [];
  // Documents the walk found and could not read. See the recordRun below.
  const unreadable = [];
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
        // ── RETRIED, BECAUSE THE SAME FETCH WORKS A MOMENT LATER ───────
        //
        // On 2026-09-11, seven of fifteen documents failed with
        // `code 20008 The user does not exist` on a GitHub runner, while
        // the other eight succeeded in the same run with the same
        // credentials -- and every one of them fetched cleanly as bot from
        // a laptop minutes afterwards. An error that one call gets and the
        // next does not is transient by definition, whatever Lark chooses
        // to call it.
        //
        // Three attempts, widening waits. NOT unlimited: a document that is
        // genuinely gone must still end up in `unreadable` rather than
        // holding the sync open, and a retry loop that hides a permanent
        // fault is the same silent-degradation bug one level down.
        content = await withRetry(() =>
          n.obj_type === "sheet" ? fetchSheet(n.obj_token, n.title) : fetchDoc(n.obj_token)
        );
        if (!content.trim()) { console.log(`  SKIP  ${n.title} — empty`); continue; }
      } catch (e) {
        // COUNTED, not just printed. A document that could not be fetched is
        // the difference between ingesting the knowledge base and ingesting
        // half of it, and on 2026-09-11 that difference was invisible: seven
        // of fifteen failed and the run recorded status "ok".
        unreadable.push({ title: n.title, why: String(e).slice(0, 160) });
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

      // ── THE PII SCAN, ON THE FINAL BODY ──────────────────────────────────
      //
      // On the ASSEMBLED body, not on `content`, because the assembled body is
      // what gets written. Scanning the input and writing the output is how a
      // redactor comes to certify text it never looked at — the same gap
      // `assertNoMoney` closes by re-scanning the final string next door.
      //
      // 16.B.2.7 — per-document, per-credential exceptions. Fetched by THIS
      // document's own (source, source_url) — the identity this same upsert
      // uses below — so an exception approved for one node can never bleed
      // into another. Only this script consults this table: teaching.ts and
      // synthesis-write.mjs have no document identity of this shape and stay
      // unconditionally enforced.
      const { data: exceptionRows, error: exErr } = await supabase
        .from("pii_scan_exceptions")
        .select("value_hash")
        .eq("source", "lark_wiki")
        .eq("source_url", n.node_token)
        .eq("active", true);
      if (exErr) throw new Error(`pii_scan_exceptions ${n.node_token}: ${exErr.message}`);
      const exemptHashes = new Set((exceptionRows ?? []).map((r) => r.value_hash));

      const scan = scanDocument({ title: n.title.trim(), content: body }, MODE, exemptHashes);
      if (MODE === "enforce") assertNoSecrets(scan, exemptHashes);

      if (scan.secrets.length) {
        credentialDocs.push({ title: n.title.trim(), rules: [...new Set(scan.secrets.map((h) => h.rule))] });
        // The RULE and the OFFSET, never the span. Printing the credential here
        // would copy it into a terminal buffer and whatever log this run lands
        // in, which is the exposure this scan exists to reduce.
        for (const h of scan.secrets) {
          console.log(`  !!    CREDENTIAL  ${h.rule} at offset ${h.index} in "${n.title.trim()}" (${h.cutText.length} chars)`);
        }
      }
      for (const h of scan.personal) {
        console.log(`  ?     personal    ${h.rule} at offset ${h.index} in "${n.title.trim()}"`);
      }

      seen.push({
        doc_type: root.docType,
        title: scan.title || n.title.trim(),
        source: "lark_wiki",
        source_url: n.node_token,
        content: MODE === "off" ? body : scan.content,
        // NULLING THE VERDICT WHEN THE SCAN IS OFF IS THE CORRECT SEMANTIC, and
        // the one place in this payload where writing a null is right. The row
        // is being replaced with text nothing looked at, so any verdict left
        // over from a previous run is a certification of DIFFERENT CONTENT.
        // Null means "not scanned", which is exactly true. Contrast `shared_at`
        // below, where the same move would silently un-publish 15 SOPs.
        pii_verdict: MODE === "off" ? null : scan.verdict,
        pii_scanned_at: MODE === "off" ? null : new Date().toISOString(),
        tags: [
          ...n.path.slice(0, -1).map((p) => p.trim()).filter(Boolean),
          ...(n.obj_type === "sheet" ? sheetTags(content) : []),
          ...(superseded ? ["superseded"] : []),
        ],
      });
      // The length of what will actually be WRITTEN, not of what arrived. A
      // redaction shortens the body, and reporting the pre-redaction figure
      // would make the one line that proves something changed say nothing.
      const written = seen[seen.length - 1].content.length;
      console.log(
        `  ${String(written).padStart(6)} chars  ${n.path.join(" > ")}` +
          (MODE !== "off" && scan.verdict !== "clean" ? `   [${scan.verdict}]` : "")
      );
    }
  }

  if (!seen.length) {
    console.log("\nNothing to ingest.");
    return;
  }

  const totalChars = seen.reduce((n, d) => n + d.content.length, 0);
  console.log(`\n${seen.length} document(s), ${(totalChars / 1024).toFixed(1)} KB total`);

  const verdicts = {};
  for (const d of seen) {
    const v = d.pii_verdict ?? "(not scanned)";
    verdicts[v] = (verdicts[v] ?? 0) + 1;
  }
  console.log(
    "PII verdicts: " +
      Object.entries(verdicts)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ")
  );

  if (DRY) {
    writeFileSync(new URL("../lark-wiki-preview.json", import.meta.url), JSON.stringify(seen, null, 1));
    console.log("Dry run — nothing written. Preview in apps/web/lark-wiki-preview.json");
    if (credentialDocs.length) reportCredentials(credentialDocs, MODE, true);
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

  // RECORD THE RUN. Every other sync does this; the wiki sync never did,
  // so `connections.lark_wiki.last_run_at` has been permanently NULL since
  // the row was created in 0143 — and the console reads that column to show
  // "last ran {when}" per data source. So the one corpus MIRA quotes as
  // POLICY was also the one source whose age nothing could report.
  //
  // It matters more here than elsewhere, not less: this sync has NO SCHEDULE
  // — no workflow, no cron, no npm script — so it runs when a person
  // remembers to run it, and "when was that" had no answer anywhere.
  //
  // recordRun never throws (record-run.mjs), so this cannot turn a
  // successful ingest into a failed one.
  // ── HALF A KNOWLEDGE BASE IS NOT A SUCCESSFUL SYNC ────────────────────
  //
  // On 2026-09-11 seven of fifteen documents failed to fetch, each with
  // `code 20008 The user does not exist`, and each was skipped and logged.
  // The run then recorded status "ok" with "8 document(s), 73621 chars", and
  // the morning report showed a green tick. **MIRA answers SOP questions from
  // these**, so for one night she was missing the SLA, the pricelist, the
  // renewal SOP and the ticket etiquette, and nothing said so.
  //
  // Skipping a document that cannot be read is right: one bad document must
  // not cost the other fourteen. Reporting that as success is not. The count
  // goes in the summary either way, so a partial ingest is visible on the
  // Platform screen and in the 06:30 message rather than only in a job log
  // nobody opens.
  await recordRun("lark_wiki", {
    status: unreadable.length ? "degraded" : "ok",
    summary:
      `${seen.length} document(s), ${totalChars} chars` +
      (unreadable.length
        ? `; ${unreadable.length} could NOT be read: ${unreadable.map((u) => u.title).slice(0, 6).join(", ")}`
        : ""),
  });

  await writeAuditLog(supabase, {
    actorType: "system",
    actorId: "sync-lark-wiki",
    entityTable: "knowledge_documents",
    entityId: "lark_wiki",
    action: "update",
    after: {
      documents: seen.length,
      chars: totalChars,
      department_key: departmentKey,
      // Rule keys and counts. NEVER the matched span — see 0127's header on why
      // a findings record must not become a second copy of the credential, and
      // note that `audit_logs` goes into the nightly backup, which goes to git.
      pii_mode: MODE,
      pii_scanner: PII_SCANNER_VERSION,
      pii_verdicts: verdicts,
    },
  });

  // ── THE RUN FAILS AFTER THE WRITE, NOT INSTEAD OF IT ──────────────────────
  //
  // Ordering that looks wrong and is not. The write must happen: it is what
  // replaces the leaked copy in `knowledge_documents` with a redacted one, and
  // aborting before it would leave the credential live in the table while the
  // run reported that it had protected us. The failure comes after, because a
  // redacted copy is not a rotated key and a green run would say it was.
  if (credentialDocs.length) {
    reportCredentials(credentialDocs, MODE, false);
    // The settings row's own description promises this: "flag: scan and
    // record, change nothing and fail nothing." Before this fix the exit
    // code was unconditional -- flag mode correctly skipped the throw and
    // the redaction, but still failed the run, contradicting its own
    // documented contract. A cron consumer (GitHub Actions) reads THIS
    // exit code, so an operator who deliberately chose flag mode -- because
    // a specific credential is meant to stay, e.g. a shared low-stakes
    // account the team is meant to see -- would still get told every night,
    // forever, that the run failed. Reported either way; only enforce fails.
    if (MODE === "enforce") process.exitCode = 1;
  }

  // ── PHASE G: RE-EMBED WHAT THIS RUN CHANGED (5.7.12) ──────────────────────
  //
  // The sync is what CHANGES a document, so it is what must re-embed one.
  // Left to a separate manual command, a wiki edit would leave
  // `knowledge_chunks` describing text that no longer exists — vectors that
  // still retrieve, still look authoritative, and quote a paragraph that was
  // deleted. That is rule S7's problem (a source change our copy cannot see)
  // pointed at the derived index instead of the rows.
  //
  // `embedCorpus` is hash-idempotent, so an unchanged corpus costs one small
  // query and no model calls at all — which is what makes it safe to run
  // unconditionally here rather than trying to pass along a changed-document
  // list this function does not cleanly have.
  //
  // NON-FATAL BY DESIGN. The sync's job is to land the documents; embedding
  // improves how they are found. A failed embed must not fail a run that
  // correctly ingested the corpus, or an outage at an embeddings provider
  // starts reporting the SOP sync as broken. Reported loudly, exit code
  // untouched.
  if (!DRY) {
    try {
      const { embedCorpus } = await import("./embed-lib.mjs");
      const result = await embedCorpus({ sb: supabase, env });
      console.log(
        `\nembeddings: ${result.embedded} document(s) re-embedded, ${result.skipped} unchanged`
      );
    } catch (err) {
      console.error(`\nEMBEDDING FAILED (the documents themselves synced fine): ${err.message ?? err}`);
      console.error("  Run `npm run embed:knowledge` once the cause is fixed, or the vector");
      console.error("  arm will keep answering from the previous version of any edited document.");
    }
  }
}

/**
 * What a person has to do about a credential in the corpus.
 *
 * Only step 1 closes the exposure. Steps 2 and 3 stop it coming back on the
 * next ingest — and the whole reason this prints on every run rather than once
 * is rule S6: a one-off data fix the sync will undo is not a fix. Here the sync
 * is the thing doing the fixing, and the SOURCE is what keeps reintroducing it.
 */
function reportCredentials(docs, mode, dry) {
  console.log("\n════════════════════════════════════════════════════════════════════");
  console.log(`CREDENTIAL FOUND IN ${docs.length} SOURCE DOCUMENT(S).`);
  for (const d of docs) console.log(`  ${d.rules.join(", ").padEnd(26)} ${d.title}`);
  console.log(
    mode === "enforce"
      ? `\nOur copy ${dry ? "would be" : "has been"} redacted. That is not the fix.`
      : "\nBRAIN_PII_SCAN is 'flag', so NOTHING was redacted. The text was written as-is."
  );
  console.log("  1. Rotate the credential on the vendor's account.");
  console.log("  2. Remove it from the Lark document.");
  console.log("  3. Re-run this sync.");
  console.log("Step 3 alone cleans this database. Only step 1 closes the exposure.");
  console.log("════════════════════════════════════════════════════════════════════");
}

main()
  .finally(() => releaseSyncSlot("lark_wiki"))
  .catch((err) => {
  console.error("SYNC FAILED:", err.message ?? err);
  process.exit(1);
});
