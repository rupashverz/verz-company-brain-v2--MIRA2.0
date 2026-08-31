#!/usr/bin/env node
/**
 * 16.0.4.4 — does `models.provider_key` actually choose the adapter?
 *
 * ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
 *
 * The registry loaded `provider_key` for every model on every request, and the
 * call site threw it away:
 *
 *     let model = (await pickModel(tier))?.modelId ?? TIER_MODELS[tier];
 *                                        ^^^^^^^^ .providerKey dropped here
 *
 * So the adapter came from `BRAIN_LLM_PROVIDER` and the model came from the
 * database, and nothing required the two to agree. Add an active Claude row in
 * the console — which `/api/admin/models` fully supports — and the next
 * question in that tier POSTs `claude-…` to api.moonshot.ai. The error that
 * comes back reads like a Moonshot outage.
 *
 * Separately, `loadChains()` filtered on `models.status` and never looked at
 * `model_providers.status`, so switching a PROVIDER off changed nothing on the
 * answering path. That column was a control the console offered and the API
 * wrote and nothing read — `client.money` all over again.
 *
 * ── WHY THIS FILE COULD NOT HAVE EXISTED BEFORE ─────────────────────────────
 *
 * Nothing under `lib/brain/llm/` had a test, and it was not an oversight: the
 * layer was UNLOADABLE by raw Node. `registry.ts` imported `@/lib/supabase` (a
 * path alias), the local imports carried no `.ts`, and `types.ts` declared
 * `LlmError` with constructor PARAMETER PROPERTIES, which are non-erasable and
 * cannot be stripped. All three are fixed in this commit; CLAUDE.md names the
 * hazard for `eval-suite.ts` and it applied here too, unnoticed, because nobody
 * had ever tried to import it.
 *
 * ── THE ASSERTION THAT PROVES THE FIX ───────────────────────────────────────
 *
 * Check 5. `pickModel(tier, "anthropic")` must return nothing, because no
 * Anthropic model is configured. **The old `pickModel` took one argument**, so
 * it ignored the filter and returned the Moonshot model — which is precisely
 * the misroute. This test cannot pass against the old code.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { providerFor, resolveProviderForTier, builtProviders } from "../lib/brain/llm/index.ts";
import { pickModel } from "../lib/brain/llm/registry.ts";

function loadEnvLocal() {
  const env = { ...process.env };
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split("\n")) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    // No .env.local — fall back to the real environment.
  }
  return env;
}

const env = loadEnvLocal();
for (const [k, v] of Object.entries(env)) process.env[k] = v;

const url = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const ref = url.match(/https:\/\/([a-z]+)\./)?.[1];
if (ref !== "jevlmkmfchxuwpuehmgy") {
  console.error(`REFUSING: expected the v2 project, got "${ref}". See CLAUDE.md.`);
  process.exit(2);
}
const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let failed = 0;
let notExercised = 0;

function check(what, ok, detail = "") {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${what}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed++;
}

/** A claim the data cannot currently exercise. Reported, never counted as a pass. */
function vacuous(what, why) {
  console.log(`  ....  ${what}\n        NOT EXERCISED: ${why}`);
  notExercised++;
}

const TIERS = ["cheap", "medium", "strong"];

console.log("\nprovider_key chooses the adapter (16.0.4)\n");

// ── 1. the adapter map ──────────────────────────────────────────────────────
console.log("1. providerFor");
{
  const built = builtProviders();
  check("at least one adapter is built", built.length > 0, built.join(", "));

  let moonshot = null;
  try {
    moonshot = providerFor("moonshot");
  } catch (err) {
    check("providerFor('moonshot') returns an adapter", false, err.message);
  }
  if (moonshot) {
    check("providerFor('moonshot') returns an adapter", moonshot.name === "moonshot", `name=${moonshot.name}`);
    check("case is not significant", providerFor("MoonShot") === moonshot, "same instance");
  }

  // ANTHROPIC IS BUILT NOW (2026-08-31), so it can no longer be this file's
  // example of an unbuilt provider. **The property being asserted has not
  // changed** — an unbuilt provider must fail HERE, not as a malformed request
  // to somebody else's endpoint — only the key that demonstrates it.
  //
  // Rewritten rather than deleted, because deleting it would remove the guard
  // that 16.0.4 exists to hold: the failure it prevents is `claude-…` being
  // POSTed to api.moonshot.ai and the error reading like a Moonshot outage.
  let anthropicProvider = null;
  try {
    anthropicProvider = providerFor("anthropic");
  } catch (err) {
    check("providerFor('anthropic') returns an adapter", false, err.message);
  }
  if (anthropicProvider) {
    check(
      "providerFor('anthropic') returns an adapter — built 2026-08-31",
      anthropicProvider.name === "anthropic",
      `name=${anthropicProvider.name}`
    );
    // Being BUILT is not being IN USE. That separation is asserted further
    // down, where `model_providers` is actually read — deliberately not
    // duplicated here with a second copy of the row data, which is how two
    // readings of one table start disagreeing.
  }

  // The unbuilt case, on a vendor that genuinely has no adapter. `openai` is
  // the honest choice: a real vendor somebody could plausibly add a models row
  // for tomorrow, rather than a nonsense string that only proves the lookup
  // fails on garbage.
  let threw = null;
  try {
    providerFor("openai");
  } catch (err) {
    threw = err;
  }
  check("providerFor('openai') throws — no adapter written", threw !== null);
  check(
    "and the message says what to do about it",
    !!threw && /build the adapter|model_providers\.status/.test(threw.message),
    threw ? threw.message.slice(0, 72) + "…" : "no error thrown"
  );

  let unknownThrew = false;
  try {
    providerFor("definitely-not-a-vendor");
  } catch {
    unknownThrew = true;
  }
  check("providerFor(unknown) throws", unknownThrew);
}

// ── 2. what the database actually says ──────────────────────────────────────
console.log("\n2. the live configuration");

const { data: provRows, error: provErr } = await db.from("model_providers").select("key, status");
if (provErr) {
  check("read model_providers", false, provErr.message);
  process.exit(1);
}
const { data: modelRows, error: modelErr } = await db
  .from("models")
  .select("model_id, provider_key, tier, status");
if (modelErr) {
  check("read models", false, modelErr.message);
  process.exit(1);
}

const activeProviders = new Set(provRows.filter((p) => p.status === "active").map((p) => p.key));
const inactiveProviders = provRows.filter((p) => p.status !== "active").map((p) => p.key);
console.log(
  `        providers: ${provRows.map((p) => `${p.key}=${p.status}`).join(", ")}\n` +
    `        models:    ${modelRows.map((m) => `${m.model_id}[${m.provider_key}/${m.tier}/${m.status}]`).join(", ")}`
);

// ── 3. every offered model has an adapter ───────────────────────────────────
console.log("\n3. every model the registry offers can actually be called");
for (const tier of TIERS) {
  const picked = await pickModel(tier);
  if (!picked) {
    console.log(`  ....  ${tier}: no model configured — the adapter's TIER_MODELS floor answers`);
    continue;
  }
  let ok = true;
  let why = "";
  try {
    providerFor(picked.providerKey);
  } catch (err) {
    ok = false;
    why = err.message.split(".")[0];
  }
  check(
    `${tier}: ${picked.modelId} (${picked.providerKey}) has a built adapter`,
    ok,
    ok ? "" : why
  );
  check(
    `${tier}: its provider is active`,
    activeProviders.has(picked.providerKey),
    picked.providerKey
  );
}

// ── 4. the tier resolves to the adapter its model names ─────────────────────
console.log("\n4. resolveProviderForTier follows the model, not the env var");
for (const tier of TIERS) {
  const picked = await pickModel(tier);
  const provider = await resolveProviderForTier(tier);
  if (picked) {
    check(
      `${tier}: adapter "${provider.name}" matches model's provider "${picked.providerKey}"`,
      provider.name === picked.providerKey
    );
  } else {
    check(`${tier}: falls back to a usable adapter`, !!provider?.name, provider?.name);
  }
}

// ── 5. THE ONE THAT CANNOT PASS AGAINST THE OLD CODE ────────────────────────
console.log("\n5. pickModel refuses to hand an adapter another vendor's model");
{
  const configured = new Set(
    modelRows.filter((m) => m.status === "active").map((m) => m.provider_key)
  );
  const absent = provRows.map((p) => p.key).find((k) => !configured.has(k)) ?? "no-such-provider";

  let crossed = [];
  for (const tier of TIERS) {
    const picked = await pickModel(tier, { providerKey: absent });
    if (picked) crossed.push(`${tier} -> ${picked.modelId} (${picked.providerKey})`);
  }
  check(
    `pickModel(tier, { providerKey }) returns nothing for every tier`,
    crossed.length === 0,
    crossed.length ? `LEAKED: ${crossed.join("; ")}` : "no model configured for it, correctly none returned"
  );

  // And the filter must not be so blunt that it breaks the ordinary path.
  const stillWorks = [];
  for (const tier of TIERS) {
    const picked = await pickModel(tier, { providerKey: "moonshot" });
    if (picked) stillWorks.push(`${tier}=${picked.modelId}`);
  }
  check(
    "pickModel(tier, 'moonshot') still returns the Moonshot models",
    stillWorks.length > 0,
    stillWorks.join(" ") || "NOTHING — the filter is too strict"
  );
}

// ── 6. the inactive-provider filter ─────────────────────────────────────────
//
// CP8: an empty row cannot corroborate. If no model row names an inactive
// provider, this check passes VACUOUSLY and must say so — the same reasoning
// that makes `eval:money` assert the unredacted record carries money first.
console.log("\n6. a model whose provider is switched off is not selectable");
{
  const shadowed = modelRows.filter(
    (m) => m.status === "active" && inactiveProviders.includes(m.provider_key)
  );
  if (shadowed.length === 0) {
    vacuous(
      "models under an inactive provider are excluded",
      `no active model names an inactive provider (inactive: ${inactiveProviders.join(", ") || "none"}). ` +
        `The filter is in loadChains() and has nothing to exclude today. ` +
        `Exercise it for real with: npm run probe:provider-guard`
    );
  } else {
    const offered = new Set();
    for (const tier of TIERS) {
      const p = await pickModel(tier);
      if (p) offered.add(p.modelId);
    }
    const leaked = shadowed.filter((m) => offered.has(m.model_id));
    check(
      `${shadowed.length} model(s) under an inactive provider stay out of rotation`,
      leaked.length === 0,
      leaked.length ? `LEAKED: ${leaked.map((m) => m.model_id).join(", ")}` : ""
    );
  }
}

// ── 7. the two capabilities (0093) ──────────────────────────────────────────
console.log("\n7. model capabilities");
{
  const { data: caps, error: capErr } = await db
    .from("models")
    .select("model_id, status, supports_tools, min_completion_tokens");

  if (capErr) {
    check("read the capability columns", false, capErr.message);
  } else {
    // NOT NULL in the schema. A null here would mean the constraint is gone.
    const nullTools = caps.filter((m) => m.supports_tools === null);
    check(
      "every model states whether it supports tools",
      nullTools.length === 0,
      nullTools.length ? `null on: ${nullTools.map((m) => m.model_id).join(", ")}` : `${caps.length} models`
    );

    // The floor is nullable on purpose — null means "nobody has probed it".
    // Reporting how many are unknown keeps that from looking like zero.
    const noFloor = caps.filter((m) => m.min_completion_tokens == null);
    console.log(
      `        floors: ${caps
        .map((m) => `${m.model_id}=${m.min_completion_tokens ?? "unknown"}`)
        .join(", ")}`
    );
    if (noFloor.length) {
      console.log(
        `        ${noFloor.length} model(s) have no floor recorded — treated as zero, which is\n` +
          "        correct for a non-reasoning model and wrong for a reasoning one."
      );
    }

    // Anything the registry offers for a tools request must actually take tools.
    let bad = 0;
    for (const tier of TIERS) {
      const picked = await pickModel(tier, { needsTools: true });
      if (picked && !picked.supportsTools) bad++;
    }
    check("no tools-incapable model is offered for a tools request", bad === 0);

    // CP8 again: with every model tools-capable, the filter has nothing to do.
    const incapable = caps.filter((m) => m.status === "active" && m.supports_tools === false);
    if (incapable.length === 0) {
      vacuous(
        "the needsTools filter excludes a tools-incapable model",
        "every active model supports tools, so the filter has nothing to exclude. " +
          "Exercise it for real with: npm run probe:provider-guard"
      );
    } else {
      const offered = [];
      for (const tier of TIERS) {
        const p = await pickModel(tier, { needsTools: true });
        if (p && incapable.some((m) => m.model_id === p.modelId)) offered.push(`${tier}=${p.modelId}`);
      }
      check(
        `${incapable.length} tools-incapable model(s) stay out of tool requests`,
        offered.length === 0,
        offered.length ? `LEAKED: ${offered.join(", ")}` : ""
      );
    }
  }
}

// ── verdict ─────────────────────────────────────────────────────────────────
console.log(
  `\n${failed === 0 ? "All checks passed" : `${failed} FAILED`}` +
    (notExercised ? ` · ${notExercised} not exercised by the current data` : "")
);
if (notExercised) {
  console.log(
    "A check the data cannot exercise is not a check that passed. It is listed\n" +
      "so nobody reads this run as covering it."
  );
}
process.exit(failed === 0 ? 0 : 1);
