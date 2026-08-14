#!/usr/bin/env node
/**
 * Verify the Lark app can read the renewals sheet.
 *
 *   node scripts/verify-lark.mjs
 *
 * Reads LARK_APP_ID / LARK_APP_SECRET / LARK_SHEET_TOKEN / LARK_SHEET_ID from
 * apps/web/.env.local (or the real environment, which wins).
 *
 * Plain .mjs with no dependencies on purpose: this has to run before anyone has
 * decided anything about the build, and the point is to fail with a message that
 * says which setup step was missed rather than a raw 403.
 *
 * Setup steps this checks: docs/LARK_APP_SETUP.md
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HOST = "https://open.larksuite.com";
const here = dirname(fileURLToPath(import.meta.url));

// Minimal .env.local reader. Real environment variables take precedence.
function loadEnv() {
  try {
    const raw = readFileSync(join(here, "..", ".env.local"), "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      // Strip inline comments and surrounding quotes.
      const value = trimmed
        .slice(eq + 1)
        .replace(/\s+#.*$/, "")
        .trim()
        .replace(/^["']|["']$/g, "");
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // No .env.local is fine if the variables are already exported.
  }
}

function need(name, hint) {
  const v = process.env[name];
  if (!v || v.startsWith("replace-with")) {
    console.error(`\n  MISSING  ${name}\n           ${hint}\n`);
    process.exit(1);
  }
  return v;
}

const ok = (m) => console.log(`  [32mOK[0m       ${m}`);
const fail = (m) => {
  console.error(`\n  [31mFAILED[0m   ${m}\n`);
  process.exit(1);
};

loadEnv();

const appId = need("LARK_APP_ID", "Credentials & Basic Info in the Lark console. Step 2.");
const appSecret = need("LARK_APP_SECRET", "Same page as the App ID. Step 2.");
const sheetToken = need("LARK_SHEET_TOKEN", "The part of the sheet URL after /sheets/.");
const sheetId = need("LARK_SHEET_ID", "The ?sheet= value in the sheet URL.");

console.log(`\nVerifying Lark access\n  host   ${HOST}\n  sheet  ${sheetToken}\n  tab    ${sheetId}\n`);

// ---- 1. Token -------------------------------------------------------------
const tokenRes = await fetch(`${HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
});
const tokenBody = await tokenRes.json();

if (tokenBody.code !== 0) {
  fail(
    `Could not get a token. code=${tokenBody.code} msg=${tokenBody.msg}\n` +
      `           Usually wrong credentials, or the app has never been released.\n` +
      `           Step 5 of docs/LARK_APP_SETUP.md — permissions do not take\n` +
      `           effect until a version is released and admin-approved.`
  );
}
const token = tokenBody.tenant_access_token;
ok(`Token acquired, valid ${tokenBody.expire}s`);

// ---- 2. Document access ---------------------------------------------------
const metaRes = await fetch(
  `${HOST}/open-apis/sheets/v2/spreadsheets/${sheetToken}/metainfo`,
  { headers: { Authorization: `Bearer ${token}` } }
);
const metaBody = await metaRes.json();

if (metaRes.status === 403 || metaBody.code !== 0) {
  fail(
    `Cannot open the spreadsheet. HTTP ${metaRes.status} code=${metaBody.code} msg=${metaBody.msg}\n` +
      `           This is almost always step 6, not the scopes: the app must be\n` +
      `           added as a collaborator on the sheet itself. Open the sheet,\n` +
      `           Share, search for the app by name, give it "Can view".`
  );
}

const sheets = metaBody.data?.sheets ?? [];
ok(`Spreadsheet readable, ${sheets.length} tab(s)`);

const tab = sheets.find((s) => s.sheetId === sheetId);
if (!tab) {
  fail(
    `Tab "${sheetId}" is not in this spreadsheet.\n` +
      `           Available: ${sheets.map((s) => `${s.title} (${s.sheetId})`).join(", ")}`
  );
}
ok(`Tab found: "${tab.title}", ${tab.rowCount} rows x ${tab.columnCount} cols`);

// ---- 3. Actually read rows ------------------------------------------------
const range = encodeURIComponent(`${sheetId}!A1:N6`);
const valRes = await fetch(
  `${HOST}/open-apis/sheets/v2/spreadsheets/${sheetToken}/values/${range}`,
  { headers: { Authorization: `Bearer ${token}` } }
);
const valBody = await valRes.json();

if (valBody.code !== 0) {
  fail(`Could not read values. code=${valBody.code} msg=${valBody.msg}`);
}

const rows = valBody.data?.valueRange?.values ?? [];
ok(`Read ${rows.length} rows`);

console.log("\n  Header row:");
console.log(
  "   ",
  (rows[0] ?? []).map((c) => (c === null || c === "" ? "(blank)" : String(c))).join(" | ")
);

console.log("\n  First data rows:");
for (const row of rows.slice(1, 5)) {
  const cells = row.map((c) => {
    if (c === null || c === "") return "-";
    const s = typeof c === "object" ? JSON.stringify(c) : String(c);
    return s.length > 22 ? s.slice(0, 21) + "…" : s;
  });
  console.log("   ", cells.join(" | "));
}

console.log("\n  All three checks passed. The sync can be built against this.\n");
