#!/usr/bin/env node
/**
 * §16.F.15.2 — THE LIVE WIRING: door-first resolution, and `decideAgent()`
 * reachable through a real door without a single real door changing.
 *
 *   node evals/door-routing.mjs
 *
 * ── THE ONE PROPERTY THIS FILE EXISTS TO PROVE ──────────────────────────────
 *
 * **All three real channels resolve to `mira`, exactly as they did before this
 * change, and every real request takes a path that costs no extra query, no
 * extra RPC and no model call.** Everything else here is secondary. That
 * property is asserted three ways, none of which is "read the code and agree":
 *
 *   1. THE OLD QUERY IS RE-RUN BY HAND — the literal
 *      `.eq("assistant_key","mira").eq("kind",k).maybeSingle()` that
 *      `resolveChannel` used before 16.F.15.2 — and its row is compared
 *      FIELD BY FIELD against the door `resolveDoor` picks with no agent
 *      supplied at all. Not "both say mira": the same key, config, agent name,
 *      reasoner and department.
 *   2. THE REAL COMPOSITION IS RUN, with SPIES on the two expensive inputs.
 *      `loadRoster` and `reaches` must be called ZERO times for a bound door.
 *      A wiring that resolved correctly but queried the roster on every
 *      question would pass (1) and fail here, which is the regression most
 *      likely to be introduced by a later "tidy-up".
 *   3. `channels` IS RE-READ AFTER EVERYTHING BELOW HAS RUN and must still
 *      hold three rows, all bound to `mira`. This file constructs a routing
 *      door and never writes one; that assertion is what makes the claim
 *      checkable rather than promised.
 *
 * ── HOW A ROUTING DOOR IS CONSTRUCTED WITHOUT TOUCHING `channels` ───────────
 *
 * `doorStub()` below wraps the REAL Supabase client and intercepts exactly one
 * table — `channels` — returning fixture rows. **Every other read goes to the
 * live database**: the roster is the real eight agents off `assistants`,
 * reachability is the real `employee_reaches_assistant()` (0108) on a real
 * employee, and the fall-through agent's name/department are read from the real
 * `mira` row. So the door is a fixture and the entire machinery it drives is
 * production's own — `resolveDoor` → `resolveAgentForDoor` → `decideAgent`, the
 * same functions `/api/brain/ask` calls, not a re-implementation of them.
 *
 * That is deliberately NOT `probe-channel-resolver.mjs` §11's technique
 * (insert a real row inside a transaction, roll back). Two reasons: `pg` is not
 * installed in this checkout, so that path reports NOT EXERCISED today; and a
 * fixture row cannot leave a trace in a table nobody meant to change, which is
 * the property that mattered most for this item.
 *
 * ── WHAT IS WIRED AND WHAT IS NOT, SAID PLAINLY ─────────────────────────────
 *
 * The mechanism is REACHABLE, not REACHED. Setting any channel's
 * `assistant_key` to NULL turns it into a routing door with no deploy — that is
 * one deliberate act, and nothing here performs it. Which door should route,
 * and whether staff are ready to be answered by a narrower specialist instead
 * of the generalist they know, is a business decision nobody has made.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const { resolveDoor, resolveChannel } = await import("../lib/brain/channels.ts");
const { resolveAgentForDoor, loadDepartmentRoster, loadAgentDescriptions, makeAgentReachCheck } =
  await import("../lib/brain/door-agent.ts");
const { decideAgentFromChannelBinding } = await import("../lib/brain/agent-router.ts");
const { agentClassifierPrompt } = await import("../lib/brain/agent-classifier.ts");
const { buildSecurityContext } = await import("../lib/brain/security-context.ts");
const { resolveIdentityFromContext } = await import("../lib/brain/access.ts");

const here = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_PATH = path.resolve(here, "../app/api/brain/ask/route.ts");
const CLASSIFIER_PATH = path.resolve(here, "../lib/brain/agent-classifier.ts");

let pass = 0;
let fail = 0;
const notExercised = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function unexercised(name, why) {
  notExercised.push(`${name} — ${why}`);
  console.log(`  ....  NOT EXERCISED  ${name} — ${why}`);
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

/**
 * Strip comments so a checker cannot match its own documentation — CLAUDE.md
 * has three incidents of exactly that on record. Blanks the content char for
 * char so every index stays where it was.
 */
function stripComments(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (two === "/*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else {
      out += src[i];
      i += 1;
    }
  }
  return out;
}

console.log("\n16.F.15.2 — DOOR-FIRST RESOLUTION, AND A ROUTING DOOR PROVEN WITHOUT ONE EXISTING\n");

// ---------------------------------------------------------------------------
section("1. THE ROUTE'S OWN SOURCE — the resolution order actually changed direction");
// ---------------------------------------------------------------------------
{
  const raw = fs.readFileSync(ROUTE_PATH, "utf8");
  const clean = stripComments(raw);

  ok(
    "the door is resolved from the KIND alone — `resolveDoor(supabase, kind, …)`, no agent in the filter",
    /await\s+resolveDoor\(\s*supabase,\s*kind,\s*\{/.test(clean),
    "this is the direction channels.ts's header says the code could not travel"
  );
  ok(
    "…and `resolveChannel(` — the agent → door lookup — is gone from this file entirely",
    !/\bresolveChannel\(/.test(clean),
    "the Lark webhook still calls it deliberately (config only); this route does not"
  );
  ok(
    "BUILT_IN_ASSISTANT_KEY survives as the DEFAULT AGENT, not as the thing the door is found by",
    /defaultAgentKey:\s*BUILT_IN_ASSISTANT_KEY/.test(clean) &&
      !/body\.assistantKey\s*\?\?\s*BUILT_IN_ASSISTANT_KEY/.test(clean),
    "`body.assistantKey ?? BUILT_IN_ASSISTANT_KEY` was the old first line and is absent"
  );
  ok(
    "the agent is read OFF THE DOOR (`channel.agentKey`), never defaulted to a literal",
    /const\s+gateAgentKey\s*=\s*channel\.agentKey;/.test(clean),
    "gateAgentKey"
  );
  ok(
    "the router's own step 1 is what decides a bound door — `resolveAgentForDoor`, not a hardcoded string",
    /await\s+resolveAgentForDoor\(\s*gatewaySecurity/.test(clean) && !/["']mira["']/.test(clean),
    "no `mira` literal anywhere in this route's executable source"
  );
  ok(
    "the routing branch is fed the door's binding facts verbatim, not re-derived",
    /boundAgentKey:\s*channel\.boundAgentKey/.test(clean) &&
      /boundAgentDepartmentKey:\s*channel\.boundAgentDepartmentKey/.test(clean),
    "AgentChannelBindingFacts, supplied by the door"
  );
  ok(
    "the roster loader is LAZY — a bound door never runs the query",
    /loadRoster:\s*\(\)\s*=>/.test(clean),
    "an arrow, not an awaited value"
  );
  ok(
    "…and so is the classifier's description load — a bound door never runs that query either",
    /makeAgentClassifier\(\(\)\s*=>/.test(clean),
    "makeAgentClassifier takes a loader, not a resolved object"
  );
}

// ---------------------------------------------------------------------------
section("2. THE REAL CLASSIFIER — 16.F.15.2's second structural obstacle, and its two numbers");
// ---------------------------------------------------------------------------
{
  const clean = stripComments(fs.readFileSync(CLASSIFIER_PATH, "utf8"));

  const providerPicks = [...clean.matchAll(/resolveProviderForTier\(/g)];
  ok(
    "exactly ONE provider pick, and it is `resolveProviderForTier(\"cheap\")`",
    providerPicks.length === 1 && /resolveProviderForTier\(\s*["']cheap["']\s*\)/.test(clean),
    `${providerPicks.length} occurrence(s)`
  );
  // THE 16.0.4 DEFECT, NAMED RATHER THAN TRUSTED: asking for the ENV provider
  // while sending `tier: "cheap"` made the MODEL come from the cheap chain and
  // the ADAPTER from an environment variable. They agreed only because one
  // adapter existed.
  ok(
    "…and NO second route to a provider: no providerFor(), no pickModel(), no BRAIN_LLM_PROVIDER, no adapter constructor",
    !/\bproviderFor\(|\bpickModel\(|BRAIN_LLM_PROVIDER|createMoonshotProvider|createOpenRouterProvider/.test(clean),
    "the exact 16.0.4 defect this file is forbidden to reintroduce"
  );
  const budgets = [...clean.matchAll(/maxTokens:\s*(\d+)/g)].map((m) => Number(m[1]));
  ok(
    "maxTokens is 512 — never 8 and never 64, the documented reasoning-model truncation trap",
    budgets.length === 1 && budgets[0] === 512,
    `maxTokens: ${budgets.join(", ") || "(none found)"}`
  );
  ok(
    "it carries its OWN deadline — this runs before the reasoner loop, outside 16.A.13.3's wall-clock budget",
    /deadlineAt:\s*Date\.now\(\)\s*\+/.test(clean),
    "a hang here would stall the question before any deadline exists to stop it"
  );
  ok(
    "the request is sent on the cheap TIER as well as through the cheap tier's adapter",
    /tier:\s*["']cheap["']/.test(clean),
    "model and adapter agree by construction, not by coincidence"
  );
  ok(
    "it parses nothing and swallows nothing — `extractAgentLabel` stays the one place an answer is read",
    !/extractAgentLabel|catch\s*\(/.test(clean),
    "two places deciding what an unusable answer means is two failure directions"
  );

  // THE PROMPT IS A CLOSED VOCABULARY, in memory, no model and no database.
  const CANDIDATES = ["records", "tickets", "renewals", "hosting", "domains", "ssl", "troubleshooting"];
  const prompt = agentClassifierPrompt(CANDIDATES, { ssl: "Certificates and their expiry." });
  ok(
    "the prompt names EVERY candidate it was given",
    CANDIDATES.every((c) => prompt.includes(c)),
    `${CANDIDATES.length} candidates`
  );
  ok(
    "…and names NO agent outside the candidate list — the closed vocabulary is closed where it is BUILT",
    !/\bmira\b/.test(prompt),
    "`mira` is the department default and is never a classifier candidate unless the caller passes it"
  );
  ok(
    "a supplied remit is used, and a missing one degrades to the bare key rather than an invented sentence",
    prompt.includes("ssl — Certificates and their expiry.") && /\n\s+domains\n/.test(prompt),
    "a made-up remit is how a model gets confidently wrong about which specialist owns a question"
  );
  ok(
    "the prompt tells the model that a VERB does not decide the agent — the same judgement the rules encode",
    /expires/.test(prompt) && /does NOT decide/.test(prompt),
    "expiry spans hosting, domains, certificates and maintenance contracts alike"
  );
}

// ---------------------------------------------------------------------------
section("3. `resolveDoor`'s PREFERENCE ORDER — fixture doors, no database");
// ---------------------------------------------------------------------------

/** A `channels` row exactly as PostgREST hands it back. */
function channelRow(key, kind, assistantKey, extra = {}) {
  return {
    key,
    kind,
    name: `${key} door`,
    status: "active",
    config: { formatting_rules: `rules for ${key}` },
    assistant_key: assistantKey,
    assistants: assistantKey
      ? { name: `${assistantKey.toUpperCase()} display`, status: "active", reasoner_key: null, department_key: "maintenance" }
      : null,
    ...extra,
  };
}

/**
 * The REAL client with exactly one table intercepted.
 *
 * `channels` answers from fixtures; everything else — `assistants`, and every
 * `rpc()` — goes to the live database. So a constructed door drives production
 * machinery over production data, and nothing is written anywhere.
 */
function doorStub(real, rows) {
  return {
    from(table) {
      if (table !== "channels") return real.from(table);
      return {
        select() {
          return {
            eq(column, value) {
              return Promise.resolve({ data: rows.filter((r) => r[column] === value), error: null });
            },
          };
        },
      };
    },
    rpc(...args) {
      return real.rpc(...args);
    },
  };
}

/** `assistants` answered from a fixture too, for the pure in-memory section. */
function offlineStub(rows, agents) {
  return {
    from(table) {
      if (table === "channels") {
        return {
          select: () => ({
            eq: (column, value) => Promise.resolve({ data: rows.filter((r) => r[column] === value), error: null }),
          }),
        };
      }
      return {
        select: () => ({
          eq: (c1, v1) => ({
            eq: (c2, v2) =>
              Promise.resolve({ data: agents.filter((a) => a[c1] === v1 && a[c2] === v2), error: null }),
            maybeSingle: () => Promise.resolve({ data: agents.find((a) => a[c1] === v1) ?? null, error: null }),
          }),
        }),
      };
    },
    rpc: async () => ({ data: false, error: null }),
  };
}

const OFFLINE_AGENTS = [
  { key: "mira", name: "MIRA fixture", status: "active", reasoner_key: null, department_key: "maintenance", description: "The generalist." },
  { key: "ssl", name: "SSL fixture", status: "active", reasoner_key: null, department_key: "maintenance", description: "Certificates." },
];

{
  // PREFERENCE 2 — exactly one door of this kind. The branch every real
  // request takes today, and the one that makes routing reachable by one edit.
  const single = offlineStub([channelRow("mira-lark", "lark", "mira")], OFFLINE_AGENTS);
  const r1 = await resolveDoor(single, "lark", { defaultAgentKey: "mira" });
  ok(
    "one door of a kind IS the door, found with no agent named at all",
    r1.ok && r1.door.key === "mira-lark" && r1.door.agentKey === "mira" && r1.door.boundAgentKey === "mira",
    r1.ok ? `${r1.door.key} → ${r1.door.agentKey}` : r1.reason
  );
  ok(
    "…and its config survives the new lookup (formatting_rules is what a Lark answer needs)",
    r1.ok && r1.door.config.formatting_rules === "rules for mira-lark",
    r1.ok ? JSON.stringify(r1.door.config) : ""
  );

  // THE SAME ROW, RECONFIGURED TO ROUTE. One edit, nothing else.
  const routing = offlineStub([channelRow("mira-lark", "lark", null)], OFFLINE_AGENTS);
  const r2 = await resolveDoor(routing, "lark", { defaultAgentKey: "mira" });
  ok(
    "setting that SAME row's assistant_key to NULL keeps it findable — as a ROUTING door",
    r2.ok && r2.door.key === "mira-lark" && r2.door.boundAgentKey === null,
    r2.ok ? `boundAgentKey=${JSON.stringify(r2.door.boundAgentKey)}` : r2.reason
  );
  ok(
    "…and a routing door still answers 'who is this request gated as' — the department's generalist",
    r2.ok && r2.door.agentKey === "mira" && r2.door.agentDepartmentKey === "maintenance",
    r2.ok ? `${r2.door.agentKey} / ${r2.door.agentDepartmentKey}` : ""
  );
  ok(
    "…while `boundAgentKey` stays NULL — `agentKey` and 'what the row says' are different questions",
    r2.ok && r2.door.agentKey === "mira" && r2.door.boundAgentKey === null,
    "the whole reason ResolvedDoor exists as a separate type"
  );

  // PREFERENCE 1 — the caller NAMED an agent. Old behaviour, exactly.
  const two = offlineStub(
    [channelRow("mira-api", "api", "mira"), channelRow("other-api", "api", "ssl")],
    OFFLINE_AGENTS
  );
  const named = await resolveDoor(two, "api", { requestedAgentKey: "ssl", defaultAgentKey: "mira" });
  ok(
    "a NAMED agent gets that agent's door and only that one",
    named.ok && named.door.key === "other-api",
    named.ok ? named.door.key : named.reason
  );
  const unknown = await resolveDoor(two, "api", { requestedAgentKey: "no-such-agent", defaultAgentKey: "mira" });
  ok(
    "…and a named agent with no door is `channel_unknown`, never a fall-through to somebody else's door",
    !unknown.ok && unknown.reason === "channel_unknown",
    unknown.ok ? "RESOLVED, which is the defect" : unknown.detail
  );

  // PREFERENCE 3 — several doors, none named. Deterministic, and it is what
  // `body.assistantKey ?? BUILT_IN_ASSISTANT_KEY` did.
  const ambiguous = await resolveDoor(two, "api", { defaultAgentKey: "mira" });
  ok(
    "several doors of one kind with no agent named falls to the DEFAULT agent's door — yesterday's behaviour",
    ambiguous.ok && ambiguous.door.key === "mira-api",
    ambiguous.ok ? ambiguous.door.key : ambiguous.reason
  );

  // A PAUSED DOOR AND A PAUSED AGENT still refuse, with their own reasons.
  const paused = offlineStub([channelRow("mira-web", "web", "mira", { status: "paused" })], OFFLINE_AGENTS);
  const pausedResult = await resolveDoor(paused, "web", { defaultAgentKey: "mira" });
  ok(
    "a paused door still refuses with `channel_paused` — the reason taxonomy is unchanged",
    !pausedResult.ok && pausedResult.reason === "channel_paused",
    pausedResult.ok ? "allowed through" : pausedResult.detail
  );

  // A ROUTING DOOR WHOSE FALL-THROUGH AGENT CANNOT BE READ fails CLOSED.
  const orphan = offlineStub([channelRow("routing-api", "api", null)], []);
  const orphanResult = await resolveDoor(orphan, "api", { defaultAgentKey: "mira" });
  ok(
    "a routing door whose default agent cannot be read refuses with `channel_unroutable` — fails CLOSED",
    !orphanResult.ok && orphanResult.reason === "channel_unroutable",
    orphanResult.ok ? "invented an agent, which is the defect" : orphanResult.detail
  );
}

// ---------------------------------------------------------------------------
section("4. THE LIVE NO-OP — the old query, re-run by hand, against what the new code picks");
// ---------------------------------------------------------------------------

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
let sb = null;

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked. Reporting it as a pass would be the vacuous");
  console.log("  corroboration CP8 names.");
  notExercised.push("the live half — no Supabase credentials");
} else {
  sb = v2Client(env);

  const { data: channelsBefore, error: cErr } = await sb
    .from("channels")
    .select("key,kind,assistant_key,status")
    .order("key");
  if (cErr) throw new Error(`channels: ${cErr.message}`);
  // 16.F.17 (2026-08-26) deliberately flipped mira-lark to routing, so this
  // no longer asserts every real door is bound — it reports the live split
  // instead, which is what the rest of this section actually branches on.
  const routingKeys = new Set(channelsBefore.filter((c) => c.assistant_key === null).map((c) => c.key));
  ok(
    "the live starting point: exactly three real doors, whichever are bound vs routing today — asserted, not assumed",
    channelsBefore.length === 3,
    channelsBefore.map((c) => `${c.key}→${c.assistant_key ?? "NULL(routes)"}`).join(" ")
  );

  const KINDS = ["lark", "api", "web"];
  for (const kind of KINDS) {
    // ── THE OLD QUERY, VERBATIM. This is the exact filter `resolveChannel`
    // ran before 16.F.15.2: agent first, kind second, one row.
    const { data: oldRow, error: oldErr } = await sb
      .from("channels")
      .select("key, kind, name, status, config, assistant_key, assistants(name, status, reasoner_key, department_key)")
      .eq("assistant_key", "mira")
      .eq("kind", kind)
      .maybeSingle();
    if (oldErr) {
      unexercised(`the ${kind} before/after comparison`, oldErr.message);
      continue;
    }

    // ── THE NEW PATH, with NO agent supplied — what /api/brain/ask now does.
    const now = await resolveDoor(sb, kind, { defaultAgentKey: "mira" });
    const doorKey = now.ok ? now.door.key : channelsBefore.find((c) => c.kind === kind)?.key;
    const routes = routingKeys.has(doorKey);

    if (!routes) {
      // ── STILL BOUND: the original byte-for-byte no-op proof, unchanged. ────
      const embedded = Array.isArray(oldRow.assistants) ? oldRow.assistants[0] : oldRow.assistants;
      const before = {
        key: oldRow.key,
        kind: oldRow.kind,
        name: oldRow.name,
        config: oldRow.config ?? {},
        agentKey: oldRow.assistant_key,
        agentName: embedded?.name?.trim() || oldRow.assistant_key,
        agentReasonerKey: embedded?.reasoner_key ?? null,
        agentDepartmentKey: embedded?.department_key ?? null,
      };
      const after = now.ok
        ? {
            key: now.door.key,
            kind: now.door.kind,
            name: now.door.name,
            config: now.door.config,
            agentKey: now.door.agentKey,
            agentName: now.door.agentName,
            agentReasonerKey: now.door.agentReasonerKey,
            agentDepartmentKey: now.door.agentDepartmentKey,
          }
        : { refused: now.reason };

      ok(
        `${kind}: still BOUND — the door the NEW lookup picks is BYTE-IDENTICAL to what the OLD (agent, kind) query returned`,
        JSON.stringify(before) === JSON.stringify(after),
        `${before.key} → ${before.agentKey}` +
          (JSON.stringify(before) === JSON.stringify(after)
            ? ""
            : `\n          before=${JSON.stringify(before)}\n          after =${JSON.stringify(after)}`)
      );

      // And through the SURVIVING old entry point, which now delegates — so
      // the Lark webhook's two calls are proven unchanged for a BOUND door.
      const viaOld = await resolveChannel(sb, "mira", kind);
      ok(
        `${kind}: \`resolveChannel("mira", …)\` — still what a bound door resolves through — returns the same door`,
        viaOld.ok && now.ok && JSON.stringify(viaOld.channel) === JSON.stringify({
          key: now.door.key,
          kind: now.door.kind,
          name: now.door.name,
          config: now.door.config,
          agentName: now.door.agentName,
          agentReasonerKey: now.door.agentReasonerKey,
          agentDepartmentKey: now.door.agentDepartmentKey,
          agentKey: now.door.agentKey,
          boundAgentKey: now.door.boundAgentKey,
          boundAgentDepartmentKey: now.door.boundAgentDepartmentKey,
        }),
        viaOld.ok ? `${viaOld.channel.key} → ${viaOld.channel.agentKey}` : viaOld.reason
      );

      const decided = decideAgentFromChannelBinding({
        boundAgentKey: now.ok ? now.door.boundAgentKey : null,
        boundAgentDepartmentKey: now.ok ? now.door.boundAgentDepartmentKey : null,
      });
      ok(
        `${kind}: \`decideAgentFromChannelBinding\` — the router's own step 1 — resolves it to \`mira\``,
        decided === "mira",
        `→ ${JSON.stringify(decided)}`
      );
    } else {
      // ── NOW ROUTES (16.F.17): the old query structurally cannot see this ──
      // door any more — proven, not assumed — and resolveChannel("mira", …)
      // correctly refuses rather than silently degrading, which is exactly
      // why 16.F.17 also moved the Lark webhook's own two calls off
      // resolveChannel onto resolveDoor (app/api/integrations/lark/webhook/
      // route.ts) — a refusal here would have meant an EMPTY config on every
      // real Lark message, the wall-of-pipe-characters failure this file's
      // own header already names.
      ok(
        `${kind}: the OLD (assistant_key='mira', kind) filter finds NOTHING for this door any more — proven, not assumed`,
        oldRow === null,
        oldRow === null ? "no row" : `unexpectedly found ${JSON.stringify(oldRow)}`
      );
      ok(
        `${kind}: the NEW resolveDoor finds it anyway, reporting it as ROUTING (boundAgentKey null)`,
        now.ok && now.door.boundAgentKey === null,
        now.ok ? `${now.door.key} bound=${JSON.stringify(now.door.boundAgentKey)} gated-as=${now.door.agentKey}` : now.reason
      );
      const viaOld = await resolveChannel(sb, "mira", kind);
      ok(
        `${kind}: \`resolveChannel("mira", …)\` correctly REFUSES now (channel_unknown) rather than silently degrading`,
        !viaOld.ok && viaOld.reason === "channel_unknown",
        !viaOld.ok ? `refused: ${viaOld.reason}` : "unexpectedly resolved"
      );
      const decided = decideAgentFromChannelBinding({
        boundAgentKey: now.ok ? now.door.boundAgentKey : null,
        boundAgentDepartmentKey: now.ok ? now.door.boundAgentDepartmentKey : null,
      });
      ok(
        `${kind}: \`decideAgentFromChannelBinding\` correctly returns null for a routing door — step 1 does not resolve here`,
        decided === null,
        `→ ${JSON.stringify(decided)}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
section("5. THE COST OF THE NO-OP: zero extra queries, zero RPCs, zero model calls");
// ---------------------------------------------------------------------------
if (!sb) {
  console.log("  SKIPPED — needs the live roster and the real doors.");
} else {
  const identity = {
    employee: { id: "00000000-0000-0000-0000-0000000000f1", full_name: "Spy", email: "spy@example.com", role_key: "staff", is_super_admin: false },
    capabilities: new Set(["client.records", "department.maintenance"]),
    isServiceCaller: false,
    allowed: true,
  };
  const security = buildSecurityContext({
    identity,
    resolvedTools: new Set(["find_client"]),
    channelKey: "mira-lark",
    agentKey: "mira",
    departmentKey: "maintenance",
    origin: "evals/door-routing",
  });

  for (const kind of ["lark", "api", "web"]) {
    const door = await resolveDoor(sb, kind, { defaultAgentKey: "mira" });
    const routes = door.ok && door.door.boundAgentKey === null;
    let rosterCalls = 0;
    let reachCalls = 0;
    let classifyCalls = 0;
    const outcome = await resolveAgentForDoor(security, {
      question: "when is the ssl certificate for abc.com expiring?", // a question a RULE would route
      boundAgentKey: door.ok ? door.door.boundAgentKey : null,
      boundAgentDepartmentKey: door.ok ? door.door.boundAgentDepartmentKey : null,
      departmentKey: door.ok ? door.door.agentDepartmentKey : null,
      loadRoster: async () => {
        rosterCalls += 1;
        return loadDepartmentRoster(sb, "maintenance", "mira");
      },
      reaches: async () => {
        reachCalls += 1;
        return true;
      },
      classify: {
        call: async () => {
          classifyCalls += 1;
          return { content: "ssl" };
        },
      },
    });
    if (!routes) {
      // BOUND — the original zero-cost no-op proof, unchanged.
      ok(
        `${kind}: still BOUND, the real composition resolves to \`mira\` — a rule that WOULD have matched \`ssl\` never runs`,
        outcome.ok && outcome.agentKey === "mira" && outcome.routed === false && outcome.decision === null,
        JSON.stringify(outcome)
      );
      ok(
        `${kind}: and it cost NOTHING — roster ${rosterCalls}, reach RPC ${reachCalls}, classifier ${classifyCalls}`,
        rosterCalls === 0 && reachCalls === 0 && classifyCalls === 0,
        "a bound door must not add a round trip to a pre-model path measured at ~301ms per trip"
      );
    } else {
      // ROUTES (16.F.17, 2026-08-26) — the deliberately OPPOSITE property.
      // An SSL-shaped question through a routing door MUST reach the `ssl`
      // specialist, which means the roster and one reach check are real,
      // paid costs now — that is the point of routing, not a regression.
      // What must still hold, "rules first" (16.F.4/16.A.6's own discipline):
      // a RULE match never spends the classifier, so classifyCalls stays 0
      // even on a door that genuinely routes.
      ok(
        `${kind}: now ROUTES — the same SSL question resolves to the \`ssl\` specialist, via the RULES step`,
        outcome.ok && outcome.agentKey === "ssl" && outcome.routed === true && outcome.decision?.method === "rule",
        JSON.stringify(outcome)
      );
      ok(
        `${kind}: routing genuinely costs a roster load and a reach check — but the RULE match means the classifier still costs nothing`,
        rosterCalls === 1 && reachCalls >= 1 && classifyCalls === 0,
        `roster ${rosterCalls}, reach RPC ${reachCalls}, classifier ${classifyCalls} — rules-first must never spend a model call to learn it did not need one`
      );
    }
  }
}

// ---------------------------------------------------------------------------
section("6. A CONSTRUCTED ROUTING DOOR, END TO END — real roster, real reach RPC, real cascade");
// ---------------------------------------------------------------------------
if (!sb) {
  console.log("  SKIPPED — needs the live roster and the real employee_reaches_assistant().");
} else {
  // This section's OWN before-snapshot -- section 4's `channelsBefore` lives
  // inside section 4's own `else` block and is out of scope here, each
  // section having its own `if (!sb) {…} else {…}` rather than one shared
  // block. Captured fresh so "nothing was written" is provable within this
  // section alone, not borrowed from a binding that does not reach this far.
  const { data: channelsBeforeSection6, error: cb6Err } = await sb
    .from("channels")
    .select("key,kind,assistant_key,status")
    .order("key");
  if (cb6Err) throw new Error(`channels (section 6 before-snapshot): ${cb6Err.message}`);

  // The fixture door. `channels` is intercepted; everything else is live.
  const stub = doorStub(sb, [channelRow("constructed-router", "api", null)]);
  const door = await resolveDoor(stub, "api", { defaultAgentKey: "mira" });
  ok(
    "a constructed routing door resolves, and reports itself as ROUTING",
    door.ok && door.door.boundAgentKey === null && door.door.agentKey === "mira",
    door.ok ? `${door.door.key}: bound=${JSON.stringify(door.door.boundAgentKey)} gated-as=${door.door.agentKey}` : door.reason
  );
  ok(
    "…and its department came from the REAL `mira` row, not from a guess",
    door.ok && door.door.agentDepartmentKey === "maintenance" && door.door.agentName === "MIRA 2.0",
    door.ok ? `${door.door.agentName} / ${door.door.agentDepartmentKey}` : ""
  );

  // ── THE ROSTER IS ONE AGENT NOW (0179), AND THAT CHANGES WHAT THIS
  //    SECTION CAN PROVE — stated rather than quietly re-baselined.
  //
  // Everything below used to assert that a constructed routing door reaches a
  // SPECIALIST: `ssl` by rule, `hosting` by classifier, and a refusal naming
  // the agent that was refused. Rupash retired the specialists on 2026-08-30
  // (*"Drop the agent layer entirely — one MIRA, specialisation lives purely
  // in tools"*), so none of those outcomes exists to be reached any more.
  //
  // The assertions are REWRITTEN to the new contract, not deleted. The
  // cascade code is untouched and still correct; what changed is the roster
  // it runs against, and the property worth guarding is now the mirror image
  // of the old one: **a routing door cannot produce a retired agent.** That
  // is a stronger guarantee than the old one and it is the one that would
  // break first if an agent were quietly reactivated.
  const roster = await loadDepartmentRoster(sb, "maintenance", "mira");
  ok(
    "the REAL roster loads ONE active agent, and it is the declared default (0179)",
    roster.length === 1 &&
      roster[0].key === "mira" &&
      roster[0].isDefault === true &&
      roster[0].departmentKey === "maintenance",
    roster.map((a) => (a.isDefault ? `${a.key}*` : a.key)).join(" ") || "(empty roster)"
  );

  const descriptions = await loadAgentDescriptions(sb, "maintenance");
  ok(
    "…and that agent carries real remit prose, so a classifier prompt never needs an invented sentence",
    Object.keys(descriptions).length === 1 && (descriptions.mira ?? "").length > 20,
    `${Object.keys(descriptions).length} description(s): mira="${(descriptions.mira ?? "").slice(0, 48)}…"`
  );

  // ── A REAL EMPLOYEE, THROUGH THE REAL RPC ────────────────────────────────
  const { data: people, error: pErr } = await sb
    .from("employees")
    .select("id, full_name, email, role_key")
    .eq("active", true)
    .eq("role_key", "staff")
    .not("email", "is", null)
    .order("full_name")
    .limit(1);
  if (pErr) throw new Error(`employees: ${pErr.message}`);
  const person = people?.[0];

  if (!person) {
    unexercised("the live routed decision", "no active staff employee with an email was found");
  } else {
    const { data: ctx, error: ctxErr } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: person.email,
      p_assistant_key: null,
      p_channel_key: null,
    });
    if (ctxErr) throw new Error(`resolve_access_context: ${ctxErr.message}`);
    // resolveIdentityFromContext, NOT resolveIdentity — the
    // resolveIdentity()/refreshSettings() crash trap, per agent-router.mjs.
    const identityLive = resolveIdentityFromContext(ctx ?? {}, { assistantKey: null });
    const securityLive = buildSecurityContext({
      identity: identityLive,
      resolvedTools: undefined,
      channelKey: door.ok ? door.door.key : "constructed-router",
      agentKey: door.ok ? door.door.agentKey : "mira",
      departmentKey: door.ok ? door.door.agentDepartmentKey : "maintenance",
      origin: "evals/door-routing live",
    });
    ok(
      `a REAL identity resolved for ${person.email} (${person.role_key}), and it carries department.maintenance`,
      identityLive.allowed && identityLive.capabilities.has("department.maintenance"),
      `allowed=${identityLive.allowed} caps=${[...identityLive.capabilities].sort().join(",")}`
    );

    const liveReaches = makeAgentReachCheck(sb, identityLive);
    const base = {
      boundAgentKey: door.ok ? door.door.boundAgentKey : null,
      boundAgentDepartmentKey: door.ok ? door.door.boundAgentDepartmentKey : null,
      departmentKey: door.ok ? door.door.agentDepartmentKey : "maintenance",
      loadRoster: async () => roster,
      reaches: liveReaches,
    };

    // (a) THE RULES STEP, reached because the door names nobody.
    {
      const out = await resolveAgentForDoor(securityLive, {
        ...base,
        question: "when does the ssl certificate for carecorner.org.sg expire?",
      });
      // `matchAgentRules` filters every rule against the LIVE roster before it
      // can fire (agent-router.ts), so with `ssl` retired its markers are inert
      // rather than wrong — the closed-vocabulary discipline paying off exactly
      // where it was meant to. The question resolves to mira, who holds
      // `get_ssl` and answers it in one turn.
      ok(
        "ROUTED: an SSL question can no longer reach a specialist — it resolves to `mira`, who holds `get_ssl`",
        out.ok && out.routed === true && out.agentKey === "mira" && out.decision?.verdict === "undecided",
        JSON.stringify(out.ok ? { agentKey: out.agentKey, method: out.decision?.method, verdict: out.decision?.verdict } : out)
      );
    }

    // (b) THE CLASSIFIER STEP, reached because no rule fired. The CALL is
    // injected here so CI spends no money; the real one's provider and token
    // budget are proven from source in section 2, and exercised live by
    // `npm run probe:agent-classifier`.
    {
      let seenCandidates = null;
      const out = await resolveAgentForDoor(securityLive, {
        ...base,
        question: "can you take a look at this for me please",
        classify: {
          call: async (_q, candidates) => {
            seenCandidates = [...candidates];
            return { content: "hosting" };
          },
        },
      });
      // The stub deliberately still answers "hosting" — a RETIRED agent. This
      // is now the more valuable case: `decideAgent` closes its vocabulary at
      // the point the answer is USED, not only where the candidate list is
      // built, so a classifier naming a retired agent is DISCARDED rather than
      // settled. Had that check been only at list-construction time, this would
      // route live traffic to an agent nobody can reach.
      ok(
        "ROUTED: a classifier naming a RETIRED agent is discarded, not honoured — the vocabulary is the live roster",
        out.ok && out.routed === true && out.agentKey === "mira" && out.decision?.verdict === "undecided",
        JSON.stringify(out.ok ? { agentKey: out.agentKey, method: out.decision?.method, verdict: out.decision?.verdict } : out)
      );
      ok(
        "…and the classifier was offered the WHOLE live roster, never pre-filtered — which is now one agent",
        seenCandidates !== null && seenCandidates.length === 1 && seenCandidates[0] === "mira",
        `candidates=${JSON.stringify(seenCandidates)}`
      );
    }

    // (c) UNDECIDED → the department's declared default, and only that.
    {
      const out = await resolveAgentForDoor(securityLive, {
        ...base,
        question: "can you take a look at this for me please",
      });
      ok(
        "UNDECIDED (no rule, no classifier offered) falls back to the department's declared default — `mira`",
        out.ok && out.routed === true && out.agentKey === "mira" && out.decision?.verdict === "undecided",
        JSON.stringify(out.ok ? { agentKey: out.agentKey, verdict: out.decision?.verdict } : out)
      );
    }

    // (d) REFUSED, NEVER REROUTED — with a REAL `false` from the REAL RPC.
    //
    // The honest limit, stated rather than skipped: no real person is refused
    // any specialist today (0152 grants all seven to staff/maintenance/
    // super_admin, and the roles that ARE refused some have zero holders). A
    // SUSPENDED employee is the one real row whose real reach is `false` — so
    // the REFUSAL below is driven by a real `false` from the real 0108
    // function, on a real employee id, rather than by a stub.
    const { data: suspended } = await sb
      .from("employees")
      .select("id, full_name, role_key")
      .eq("active", true)
      .eq("role_key", "suspended")
      .limit(1);
    const blocked = suspended?.[0];
    if (!blocked) {
      unexercised("the real-false refusal", "no suspended employee exists to read a real `false` from");
    } else {
      const realFalse = makeAgentReachCheck(sb, { employee: { id: blocked.id }, isServiceCaller: false });
      const sslReach = await realFalse("ssl");
      ok(
        `the REAL employee_reaches_assistant() answers FALSE for a real employee (${blocked.full_name}, ${blocked.role_key}) — this file can SEE a refusal`,
        sslReach === false,
        "an eval that cannot see the negative case proves nothing about the positive one"
      );
      const out = await resolveAgentForDoor(securityLive, {
        ...base,
        question: "when does the ssl certificate for carecorner.org.sg expire?",
        reaches: realFalse,
      });
      // THE REFUSAL BRANCH HAS NO SUBJECT ANY MORE, and saying so is more
      // honest than re-pointing the assertion at `mira` and calling it a pass.
      // `agent_not_permitted` requires a step to first PROPOSE a specialist;
      // with the roster at one, no rule fires and the classifier's vocabulary
      // holds only `mira`, so nothing is ever proposed to be refused. The
      // cascade branch that produces it is unchanged and still covered by the
      // constructed-roster cases in `evals/agent-router.mjs`.
      unexercised(
        "a live `agent_not_permitted` refusal naming the refused specialist",
        "0179 retired all seven specialists, so no step can propose one to be refused; the branch is proven " +
          "against constructed rosters in evals/agent-router.mjs, and the real `false` above shows this file " +
          "can still see a negative"
      );
      // The stronger half SURVIVES, and now covers all seven rather than six.
      // This is the assertion that would fail first if a retired agent were
      // quietly reactivated, or if a fallback ever substituted one.
      ok(
        "NO retired agent appears anywhere in the outcome — a routing door cannot produce one",
        !/\b(ssl|records|tickets|renewals|hosting|domains|troubleshooting)\b/.test(
          JSON.stringify(out.ok ? { agentKey: out.agentKey, decision: out.decision } : out)
        ),
        "answering out of a retired agent's prompt and tool set is the failure this whole collapse removes"
      );
    }
  }

  // ── NOTHING WAS WRITTEN. The assertion that makes the rest safe to believe.
  //
  // Compared against `channelsBeforeSection6` (this section's own snapshot,
  // captured above), not against a hardcoded "all bound to mira" — 16.F.17
  // (2026-08-26) made that literal false for mira-lark, and a genuine
  // before/after comparison is the stronger property anyway: this section
  // constructed a FIXTURE routing door via a stub, and what actually matters
  // is that doing so left the REAL table exactly as THIS SECTION found it,
  // whatever that state is.
  const { data: channelsAfter, error: aErr } = await sb
    .from("channels")
    .select("key,kind,assistant_key,status")
    .order("key");
  ok(
    "AFTER everything above: `channels` is byte-identical to how THIS SECTION found it — it constructed a door and wrote none",
    !aErr && JSON.stringify(channelsAfter) === JSON.stringify(channelsBeforeSection6),
    aErr ? aErr.message : channelsAfter.map((c) => `${c.key}→${c.assistant_key ?? "NULL(routes)"}`).join(" ")
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log(`${notExercised.length} NOT EXERCISED (not counted as passing):`);
  for (const n of notExercised) console.log(`  - ${n}`);
}
console.log("");
process.exitCode = fail === 0 ? 0 : 1;
