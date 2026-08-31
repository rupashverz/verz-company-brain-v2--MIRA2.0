#!/usr/bin/env node
/**
 * §16.E.17 — SESSION memory: resolving a follow-up against the previous turn.
 *
 *   node evals/session-memory.mjs
 *
 * Proves `lib/brain/session-memory.ts`'s own header claims:
 *
 *   1. IDENTITY. A candidate prior turn is never resolved unless it belongs
 *      to the SAME employee asking the current question — proven both in
 *      memory and against two REAL, different employees' real conversations.
 *   2. CAPABILITY. Even for the same person, a reference is only surfaced
 *      from a tool call whose tool is STILL in the current asker's allowed
 *      set — a role downgrade between turns is honoured, not the role that
 *      was in effect when the candidate turn happened.
 *   3. NO MONEY CAN CROSS THE BOUNDARY, structurally — proven against a REAL
 *      `tool_calls.result_summary` row carrying a real six-figure dollar
 *      total, showing the built context line contains it nowhere (the type
 *      this module reads, `RecordedToolCall`, has no field for it at all).
 *   4. THE MECHANISM AGAINST REAL DATA — a genuine, already-occurred
 *      production incident (below) where MIRA forgot a client 40 seconds
 *      into the same Lark chat, and this module's resolution would have
 *      fixed it.
 *
 * ── THE INCIDENT THIS EVAL IS BUILT AROUND, FOUND LIVE, NOT INVENTED ────────
 *
 * 2026-08-16, Lark, Rupash, conversation ids below:
 *
 *   16:23:49  "When does Tan Wei Auto's domain expire?"
 *             -> search_clients("Tan Wei Auto") -> client_360(clientId=
 *             9c8c9c2b-a7c3-4112-be4c-15b742a0bd55) -> correct answer.
 *   16:24:29  (40s later, same chat) "Is their maintenance still active?"
 *             -> ZERO tool calls. MIRA: "Happy to check — but I don't have a
 *             client in context yet. Which client do you mean?"
 *   16:26:09  (100s later) "Tan Wei Auto's" — Rupash retypes the name, and
 *             only then gets the maintenance answer.
 *
 * This is §16.E.17's own motivating text ("what about the hosting?") having
 * already happened, word for word in spirit, in the real ledger. Section 5
 * proves `resolveSessionMemory` resolves the SECOND turn against the FIRST
 * one's real `client_360` call.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const {
  resolveSessionReference,
  buildSessionContextLine,
  findCandidateSessionTurn,
  resolveSessionMemory,
  ENTITY_TOOL_NAMES,
  SESSION_WINDOW_MINUTES,
} = await import("../lib/brain/session-memory.ts");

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
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

console.log("\n16.E.17 — SESSION MEMORY: RESOLVE A FOLLOW-UP, SAFELY OR NOT AT ALL\n");

// A minimal candidate turn + tool-call fixture builder.
function turn(overrides) {
  return {
    conversationId: "c-prev-0000000000000000000000000000",
    employeeId: "emp-A",
    question: "When does Acme's domain expire?",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}
function call(seq, toolName, args) {
  return { seq, toolName, arguments: args };
}

// ---------------------------------------------------------------------------
// Section 1 — resolveSessionReference, IN MEMORY, over every branch
// ---------------------------------------------------------------------------
section("1. resolveSessionReference — the pure decision, exhaustively");

{
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "search_clients", { query: "Acme" }), call(2, "client_360", { clientId: "acme-uuid" })];
  const ref = resolveSessionReference(candidate, calls, {
    employeeId: "emp-A",
    allowedTools: new Set(["search_clients", "client_360"]),
  });
  ok(
    "same employee, tool allowed: resolves to the MOST RECENT qualifying call (client_360), not search_clients",
    ref?.toolName === "client_360" && ref.argKey === "clientId" && ref.argValue === "acme-uuid",
    JSON.stringify(ref)
  );
}
{
  // THE PRIMARY ADVERSARIAL PROOF (16.E.17.2), in memory first.
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "client_360", { clientId: "acme-uuid" })];
  const ref = resolveSessionReference(candidate, calls, {
    employeeId: "emp-B", // a DIFFERENT person is asking now
    allowedTools: new Set(["client_360", "find_client", "website_360", "search_clients"]), // every capability, including money-adjacent ones — irrelevant
  });
  ok(
    "DIFFERENT asker: refused OUTRIGHT regardless of how permissive the current asker's own tool set is",
    ref === null,
    JSON.stringify(ref)
  );
}
{
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "client_360", { clientId: "acme-uuid" })];
  const ref = resolveSessionReference(candidate, calls, { employeeId: null, allowedTools: undefined });
  ok("no current identity at all (machine/unknown caller): refused, mirrors findRateableConversation's own guard", ref === null);
}
{
  const candidate = turn({ employeeId: null }); // an unattributed prior turn
  const calls = [call(1, "client_360", { clientId: "acme-uuid" })];
  const ref = resolveSessionReference(candidate, calls, { employeeId: "emp-A", allowedTools: undefined });
  ok(
    "candidate turn itself has NO attributed employee (machine/unknown asker): can never match a real current person",
    ref === null
  );
}
{
  // GATE 2, isolated: SAME person, but the tool is no longer in their allowed set.
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "client_360", { clientId: "acme-uuid" })];
  const ref = resolveSessionReference(candidate, calls, {
    employeeId: "emp-A", // identity matches
    allowedTools: new Set(["knowledge_search"]), // client_360 is NOT in it — e.g. a role downgrade to 'viewer'
  });
  ok(
    "SAME asker, but client_360 no longer in their CURRENT allowed tools: refused — a role downgrade is honoured",
    ref === null
  );
}
{
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "knowledge_search", { query: "cloudflare cache" })];
  const ref = resolveSessionReference(candidate, calls, { employeeId: "emp-A", allowedTools: undefined });
  ok(
    "the ONLY prior tool call named no single entity (knowledge_search): nothing to carry forward, not a guess",
    ref === null
  );
}
{
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "search_clients", { query: "Group" })];
  const ref = resolveSessionReference(candidate, calls, { employeeId: "emp-A", allowedTools: undefined });
  ok(
    "the only prior call was search_clients (a CANDIDATE LIST, not a resolved entity): deliberately excluded, nothing carried forward",
    ref === null
  );
}
{
  const candidate = turn({ employeeId: "emp-A" });
  const ref = resolveSessionReference(candidate, [], { employeeId: "emp-A", allowedTools: undefined });
  ok("candidate turn made no tool calls at all: refused, nothing to point at", ref === null);
}
{
  const ref = resolveSessionReference(null, [], { employeeId: "emp-A", allowedTools: undefined });
  ok("no candidate turn at all: refused outright, the same as today's cold-every-time behaviour", ref === null);
}
{
  // undefined allowedTools ("no filtering") behaves as "every entity tool reachable" — the SAME contract ReasonerRequest.allowedTools already uses for a service caller.
  const candidate = turn({ employeeId: "emp-A" });
  const calls = [call(1, "website_360", { domain: "acme.com" })];
  const ref = resolveSessionReference(candidate, calls, { employeeId: "emp-A", allowedTools: undefined });
  ok(
    "allowedTools===undefined ('no filtering', service-caller/allow_all shape): the tool is treated as reachable",
    ref?.toolName === "website_360" && ref.kind === "website" && ref.argValue === "acme.com",
    JSON.stringify(ref)
  );
}
{
  // Every entity tool's extraction, individually, so a future tool rename or arg-key change is caught here rather than only in the generic case above.
  const cases = [
    [call(1, "client_360", { clientId: "c1" }), { toolName: "client_360", kind: "client", argKey: "clientId", argValue: "c1" }],
    [call(1, "find_client", { query: "Acme Pte Ltd" }), { toolName: "find_client", kind: "client", argKey: "query", argValue: "Acme Pte Ltd" }],
    [call(1, "website_360", { websiteId: "w1" }), { toolName: "website_360", kind: "website", argKey: "websiteId", argValue: "w1" }],
    [call(1, "website_360", { domain: "acme.com" }), { toolName: "website_360", kind: "website", argKey: "domain", argValue: "acme.com" }],
    [call(1, "live_site_check", { domain: "acme.com", recorded_expiry: "2026-01-01" }), { toolName: "live_site_check", kind: "website", argKey: "domain", argValue: "acme.com" }],
  ];
  let allOk = true;
  const details = [];
  for (const [c, expected] of cases) {
    const ref = resolveSessionReference(turn({ employeeId: "emp-A" }), [c], { employeeId: "emp-A", allowedTools: undefined });
    const matches = ref?.toolName === expected.toolName && ref?.kind === expected.kind && ref?.argKey === expected.argKey && ref?.argValue === expected.argValue;
    if (!matches) allOk = false;
    details.push({ tool: c.toolName, ref, expected, matches });
  }
  ok("every entity tool's own argument shape extracts correctly (client_360, find_client, website_360 x2, live_site_check)", allOk, JSON.stringify(details));
}
{
  // websiteId preferred over domain when BOTH are present (matches the tool's own "Preferred" wording for the id).
  const ref = resolveSessionReference(
    turn({ employeeId: "emp-A" }),
    [call(1, "website_360", { websiteId: "w1", domain: "acme.com" })],
    { employeeId: "emp-A", allowedTools: undefined }
  );
  ok("website_360 with BOTH websiteId and domain present: the id is preferred", ref?.argKey === "websiteId" && ref.argValue === "w1", JSON.stringify(ref));
}
{
  // Empty/blank/non-string argument values are not usable references.
  const cases = [
    call(1, "client_360", { clientId: "" }),
    call(1, "client_360", { clientId: "   " }),
    call(1, "client_360", { clientId: 12345 }),
    call(1, "client_360", {}),
  ];
  let allNull = true;
  for (const c of cases) {
    const ref = resolveSessionReference(turn({ employeeId: "emp-A" }), [c], { employeeId: "emp-A", allowedTools: undefined });
    if (ref !== null) allNull = false;
  }
  ok("blank, whitespace-only, non-string or absent argument values are never treated as a usable reference", allNull);
}
{
  // A tool this module has never heard of contributes nothing rather than being guessed at.
  const ref = resolveSessionReference(
    turn({ employeeId: "emp-A" }),
    [call(1, "some_future_tool", { clientId: "c1" })],
    { employeeId: "emp-A", allowedTools: undefined }
  );
  ok("an unrecognised tool name (added later, not yet taught to this module) contributes nothing — no guessing", ref === null);
}
// 16.F.29.7. THIS USED TO ASSERT THE COUNT — "exactly these four" — and the
// count is the one thing here not worth pinning: it changes whenever a tool
// that names one entity is added, and an assertion whose only failure mode is
// "somebody did the intended thing" gets bumped without being read. The list
// grew from 4 to 13 when the per-client specialists were added, and bumping a
// literal would have proved nothing about whether the NEW entries belong.
//
// What is worth pinning is the PROPERTY: every name here is a real tool, and
// `search_clients` is not among them. That second half is the load-bearing
// one — `search_clients` returns a candidate LIST, so carrying it forward
// would assert a specific client where none was ever confirmed, and it is the
// single most tempting entry to add by mistake because it is the tool the
// model reaches for most.
ok(
  "every ENTITY_TOOL_NAME is a real tool, with no duplicates",
  new Set(ENTITY_TOOL_NAMES).size === ENTITY_TOOL_NAMES.length &&
    ENTITY_TOOL_NAMES.length > 0 &&
    ENTITY_TOOL_NAMES.every((t) => /^[a-z][a-z0-9_]*$/.test(t)),
  `${ENTITY_TOOL_NAMES.length} tools`
);
ok(
  "…and `search_clients` is NOT one of them — a candidate list never names an entity",
  !ENTITY_TOOL_NAMES.includes("search_clients"),
  JSON.stringify(ENTITY_TOOL_NAMES)
);
// The four originals must survive any later edit to the list. Named
// individually because each was added for a reason recorded in the module,
// and losing one silently would look like a shorter list rather than a
// regression.
ok(
  "the four original entity tools are all still present",
  ["client_360", "find_client", "website_360", "live_site_check"].every((t) => ENTITY_TOOL_NAMES.includes(t)),
  ""
);

console.log("");

// ---------------------------------------------------------------------------
// Section 2 — MONEY CANNOT CROSS THE BOUNDARY, proven against a REAL row
// ---------------------------------------------------------------------------
section("2. NO MONEY CROSSES — proven against a REAL result_summary carrying a real six-figure total");

{
  // Captured live 2026-08-25 from a real tool_calls row (find_client, SATO
  // Global Business Services Pte Ltd) — the asker that turn held
  // client.money, so `coverageSuffix` (trace.ts) appended the real total.
  // Reproduced verbatim as the STRING this eval checks for absence — this is
  // not a synthetic "$12,000"-shaped placeholder, it is the actual figure
  // that sat in the actual database at investigation time.
  const REAL_RESULT_SUMMARY =
    'resolved "SATO Global Business Services Pte Ltd" and loaded: SATO Global Business Services Pte Ltd: ' +
    "13 plans, 2 active, 6 lines, 0 tickets [cov: service_lines 960 SGD over 2/6 · maintenance_all " +
    "1,604,792 SGD over 8/13 · maintenance_active 401,198 SGD over 2/2]";
  const REAL_ARGUMENTS = { query: "SATO Global Business Services Pte Ltd" };

  // The structural guarantee, checked first: RecordedToolCall (the type this
  // whole module accepts) has no field for result_summary/result_payload —
  // so there is no way to even CONSTRUCT a call carrying it. Demonstrated by
  // building the exact call this module would have received from the real
  // trace, and showing every key on it.
  const recordedCall = call(1, "find_client", REAL_ARGUMENTS);
  ok(
    "the RecordedToolCall built from the real trace carries only {seq, toolName, arguments} — result_summary is not a field that exists on it",
    Object.keys(recordedCall).sort().join(",") === "arguments,seq,toolName",
    JSON.stringify(Object.keys(recordedCall))
  );

  const candidate = turn({ employeeId: "emp-A", question: "What's the contract value for SATO?" });
  const ref = resolveSessionReference(candidate, [recordedCall], { employeeId: "emp-A", allowedTools: undefined });
  const line = ref ? buildSessionContextLine(candidate, ref) : "";

  ok("the real find_client call still resolves to a usable reference (the query string)", ref?.argValue === "SATO Global Business Services Pte Ltd", JSON.stringify(ref));
  ok(
    "the built context line does NOT contain the real dollar total anywhere — the exact bytes that sat in result_summary",
    !line.includes("1,604,792") && !line.includes("401,198") && !line.includes("960 SGD") && !line.includes("[cov:"),
    line
  );
  ok(
    "…and, the strongest form of the check: the built line is not even a SUBSTRING relationship with result_summary at all",
    !REAL_RESULT_SUMMARY.includes(line) && !line.includes("plans") && !line.includes("lines") && !line.includes("tickets"),
    line
  );
}

console.log("");

// ---------------------------------------------------------------------------
// Section 3 — buildSessionContextLine: shape and content
// ---------------------------------------------------------------------------
section("3. buildSessionContextLine — names the prior question, instructs RE-resolution, never asserts a fact");

{
  const candidate = turn({ employeeId: "emp-A", question: "When does Acme's domain expire?" });
  const ref = { toolName: "client_360", kind: "client", argKey: "clientId", argValue: "acme-uuid" };
  const line = buildSessionContextLine(candidate, ref);
  ok("carries the PRIOR question verbatim, for the model to judge topical continuity itself", line.includes("When does Acme's domain expire?"), line);
  ok("names the tool and argument that resolved it", line.includes("client_360") && line.includes("acme-uuid"), line);
  ok(
    "instructs the model to RE-CALL the lookup itself rather than asserting the entity as settled fact — the load-bearing sentence for 16.E.17.2",
    /calling the same lookup yourself/i.test(line),
    line
  );
  ok("gives the model an explicit escape hatch for a genuinely new question", /treat it as new/i.test(line), line);
}

console.log("");

// ---------------------------------------------------------------------------
// Section 4 — LIVE: the real production incident this eval is named for
// ---------------------------------------------------------------------------
section("4. LIVE — findCandidateSessionTurn / resolveSessionMemory against real ai_conversations + tool_calls");

const env = loadEnvLocal();
const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);

if (!hasCredentials) {
  console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI).");
  console.log("  Nothing below was checked. This run says nothing about the live schema,");
  console.log("  and reporting it as a pass would be the vacuous CP8 corroboration.");
  notExercised.push("the entire live section — no credentials");
} else {
  const sb = v2Client(env);

  // Re-verify the schema claim this file's header and session-memory.ts's own
  // header both make, live, rather than trusting either.
  const { data: cols, error: colsErr } = await sb.from("ai_conversations").select("*").limit(1);
  if (colsErr) throw new Error(`ai_conversations: ${colsErr.message}`);
  const colNames = cols?.[0] ? Object.keys(cols[0]) : [];
  ok(
    "ai_conversations has NO turn-linking column of any kind — no parent_conversation_id, thread_id or session_id",
    !["parent_conversation_id", "thread_id", "session_id", "previous_conversation_id"].some((c) => colNames.includes(c)),
    colNames.length ? JSON.stringify(colNames) : "(table empty — could not sample columns)"
  );

  // ---- THE REAL INCIDENT ----------------------------------------------
  const TAN_WEI_FIRST_ASK = "15fec597-2bd1-4719-9001-d6d53f4dcb7c"; // "When does Tan Wei Auto's domain expire?"
  const TAN_WEI_FOLLOWUP = "9b2dcfa9-a379-4e49-bfe8-ba6815ecc9ce"; // "Is their maintenance still active?" — real answer: "I don't have a client in context yet."
  const RUPASH_ID = "2a9f6b5b-4aba-4ed1-bdb1-bda5feadcddf"; // super_admin, verified live below
  const TAN_WEI_CLIENT_ID = "9c8c9c2b-a7c3-4112-be4c-15b742a0bd55";

  const { data: first, error: firstErr } = await sb.from("ai_conversations").select("id, question, requested_by_employee_id, created_at").eq("id", TAN_WEI_FIRST_ASK).maybeSingle();
  if (firstErr) throw new Error(firstErr.message);
  if (!first) {
    notExercised.push(`the real Tan Wei Auto incident — conversation ${TAN_WEI_FIRST_ASK} no longer exists (data changed since investigation)`);
  } else {
    ok(
      "the real incident's first conversation is exactly as recorded: Rupash asking about Tan Wei Auto's domain",
      first.question === "When does Tan Wei Auto's domain expire?" && first.requested_by_employee_id === RUPASH_ID,
      JSON.stringify(first)
    );

    const { data: rupashRow } = await sb.from("employees").select("id, email, role_key, active").eq("id", RUPASH_ID).maybeSingle();
    ok("Rupash's real employee row resolves, active, role recorded", Boolean(rupashRow?.active), JSON.stringify(rupashRow));

    const { data: rupashCaps } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: rupashRow?.email ?? null,
      p_assistant_key: "mira",
      p_channel_key: "mira-lark",
    });
    const rupashAllowedTools = new Set(
      ((await sb.rpc("assistant_permitted_tools", { p_assistant_key: "mira" })).data ?? [])
        .filter((r) => (rupashCaps?.capabilities ?? []).includes(r.capability_key))
        .map((r) => r.tool_name)
    );
    ok(
      "Rupash's REAL, live-resolved capabilities include client.records, so client_360 is in his allowed tool set today",
      rupashAllowedTools.has("client_360"),
      JSON.stringify([...rupashAllowedTools])
    );

    // THE POSITIVE PROOF: resolveSessionMemory, called exactly as a future
    // route.ts would call it, for the REAL second turn of the real incident.
    const resolved = await resolveSessionMemory(sb, {
      currentEmployeeId: RUPASH_ID,
      currentAllowedTools: rupashAllowedTools,
      channelKey: "lark",
      excludeConversationId: TAN_WEI_FOLLOWUP,
      explicitPreviousConversationId: TAN_WEI_FIRST_ASK,
    });
    ok(
      "THE FIX: resolveSessionMemory, given the real incident's two conversation ids, resolves the follow-up against Tan Wei Auto's real client_360 call",
      resolved?.reference?.toolName === "client_360" && resolved.reference.argValue === TAN_WEI_CLIENT_ID,
      JSON.stringify(resolved)
    );
    ok(
      "…and the context line it would have injected names Tan Wei Auto's own prior question, not a generic hint",
      Boolean(resolved?.contextLine?.includes("Tan Wei Auto")),
      resolved?.contextLine ?? "(null)"
    );

    // THE IMPLICIT PATH, same real data, no explicit id supplied — proves the
    // Lark-shaped caller (which has no client-side session state to send)
    // still resolves this correctly via recency + identity alone.
    //
    // `now` PINNED to 60s after the real incident's own timestamp — not the
    // wall clock at eval-run time. The window is always relative to when the
    // QUESTION ARRIVES, and in a live request that is always "now" for real;
    // replaying a 9-day-old incident against a table that has since
    // accumulated newer, unrelated real traffic needs the same relative
    // anchor a live request would have had on 2026-08-16, or the query would
    // legitimately (and correctly) find whatever is most recent TODAY instead.
    const asOf = new Date(new Date(first.created_at).getTime() + 60_000);
    const resolvedImplicit = await resolveSessionMemory(sb, {
      currentEmployeeId: RUPASH_ID,
      currentAllowedTools: rupashAllowedTools,
      channelKey: "lark",
      excludeConversationId: TAN_WEI_FOLLOWUP,
      explicitPreviousConversationId: null,
      now: asOf,
    });
    ok(
      "IMPLICIT path (no explicit link — the shape every real caller uses today): the most recent real prior conversation, found by recency + identity alone, is this SAME Tan Wei Auto turn",
      resolvedImplicit?.candidate?.conversationId === TAN_WEI_FIRST_ASK,
      JSON.stringify(resolvedImplicit?.candidate)
    );

    // ---- THE ADVERSARIAL PROOF, ON REAL DATA: a DIFFERENT real employee ----
    const IRAH_ID = "035ce641-8048-4682-ab53-ef6e02a31382"; // staff, verified live below — has client.records
    const { data: irahRow } = await sb.from("employees").select("id, email, role_key, active").eq("id", IRAH_ID).maybeSingle();
    if (!irahRow) {
      notExercised.push("the cross-employee live proof — Irah's employee row no longer exists");
    } else {
      const { data: irahCaps } = await sb.rpc("resolve_access_context", {
        p_lark_open_id: null,
        p_email: irahRow.email,
        p_assistant_key: "mira",
        p_channel_key: "mira-lark",
      });
      const irahAllowedTools = new Set(
        ((await sb.rpc("assistant_permitted_tools", { p_assistant_key: "mira" })).data ?? [])
          .filter((r) => (irahCaps?.capabilities ?? []).includes(r.capability_key))
          .map((r) => r.tool_name)
      );
      ok(
        "Irah is a genuinely DIFFERENT real employee, and her real capabilities ALSO include client.records — this isolates the identity check from any capability difference",
        irahRow.id !== RUPASH_ID && irahAllowedTools.has("client_360"),
        JSON.stringify({ irahId: irahRow.id, rupashId: RUPASH_ID, irahHasClientRecords: irahAllowedTools.has("client_360") })
      );

      const resolvedForIrah = await resolveSessionMemory(sb, {
        currentEmployeeId: IRAH_ID, // a DIFFERENT real person now asking
        currentAllowedTools: irahAllowedTools, // her own real, sufficient capabilities
        channelKey: "lark",
        excludeConversationId: "unrelated-current-turn-for-irah",
        explicitPreviousConversationId: TAN_WEI_FIRST_ASK, // Rupash's real conversation, named explicitly
      });
      ok(
        "THE ADVERSARIAL PROOF: Irah is refused Rupash's real Tan Wei Auto session even though she EXPLICITLY named its id and her own role would otherwise permit client_360 — proves the refusal is about WHO asked, not WHAT they may do",
        resolvedForIrah === null,
        JSON.stringify(resolvedForIrah)
      );
    }

    // ---- THE CAPABILITY-DOWNGRADE PROOF, ON REAL DATA ----------------------
    // Rupash himself, but simulating that his role no longer carries
    // client.records (a real downgrade shape — 'viewer' holds only
    // renewals/knowledge/department.maintenance per the live role_capabilities
    // table, re-verified below) between the candidate turn and now.
    const { data: viewerCaps } = await sb.from("role_capabilities").select("capability_key").eq("role_key", "viewer");
    const viewerCapSet = new Set((viewerCaps ?? []).map((r) => r.capability_key));
    ok(
      "re-verified live: the real 'viewer' role does NOT carry client.records today",
      !viewerCapSet.has("client.records"),
      JSON.stringify([...viewerCapSet])
    );
    const viewerAllowedTools = new Set(
      ((await sb.rpc("assistant_permitted_tools", { p_assistant_key: "mira" })).data ?? [])
        .filter((r) => viewerCapSet.has(r.capability_key))
        .map((r) => r.tool_name)
    );
    const resolvedAsViewer = await resolveSessionMemory(sb, {
      currentEmployeeId: RUPASH_ID, // the SAME real person as the candidate turn
      currentAllowedTools: viewerAllowedTools, // but downgraded to viewer's real tool set
      channelKey: "lark",
      excludeConversationId: TAN_WEI_FOLLOWUP,
      explicitPreviousConversationId: TAN_WEI_FIRST_ASK,
    });
    ok(
      "SAME real person, downgraded to the real 'viewer' tool set (no client_360): refused — a role change since the candidate turn is honoured even for the identical asker",
      resolvedAsViewer === null,
      JSON.stringify(resolvedAsViewer)
    );

    // ---- THE REAL "NOTHING TO OFFER" CASE ----------------------------------
    // The real follow-up conversation itself made ZERO tool calls (confirmed
    // live below) — recorded here as the honest state of the incident BEFORE
    // any fix, and as a second, independent real-data case (a candidate whose
    // OWN prior turn, one further back, has no qualifying call).
    const { data: followupCalls } = await sb.from("tool_calls").select("id").eq("conversation_id", TAN_WEI_FOLLOWUP);
    ok(
      "re-verified live: the real follow-up turn made ZERO tool calls — MIRA had nothing to answer from, matching its own recorded answer ('I don't have a client in context yet')",
      (followupCalls ?? []).length === 0,
      `${(followupCalls ?? []).length} tool_calls row(s)`
    );
  }

  // A cross-client (non-entity) real follow-up, to confirm this module
  // correctly offers NOTHING for a shape it should not guess at, on real data.
  const WEATHER_FOLLOWUP = "219f4a89-eb17-4302-8fce-2118501e379c"; // "what about tomorrow ?"
  const { data: wf } = await sb.from("ai_conversations").select("id, requested_by_employee_id, question, created_at").eq("id", WEATHER_FOLLOWUP).maybeSingle();
  if (!wf) {
    notExercised.push("the real cross-client 'what about tomorrow?' case — conversation no longer exists");
  } else {
    // Same reasoning as the Tan Wei Auto implicit-path test above: pin `now`
    // to just after this real turn's own timestamp, or the 15-minute window
    // is measured against 2026-08-25 instead of the real 2026-08-17 moment.
    const found = await findCandidateSessionTurn(sb, {
      currentEmployeeId: wf.requested_by_employee_id,
      channelKey: "lark",
      excludeConversationId: WEATHER_FOLLOWUP,
      now: new Date(new Date(wf.created_at).getTime() + 1_000),
    });
    if (found) {
      const ref = resolveSessionReference(found.candidate, found.toolCalls, {
        employeeId: wf.requested_by_employee_id,
        allowedTools: undefined,
      });
      ok(
        "real cross-client follow-up ('what about tomorrow?', continuing a portfolio-wide expiring_maintenance count): correctly resolves to NOTHING — there is no single entity to point at, and this module does not invent one",
        ref === null,
        JSON.stringify({ candidateQuestion: found.candidate.question, ref })
      );
    } else {
      notExercised.push("the real cross-client case — no candidate turn found within the session window (data may have shifted)");
    }
  }

  notExercised.push(
    `SESSION_WINDOW_MINUTES=${SESSION_WINDOW_MINUTES} itself — a stated judgement call, not a measured one; no corpus of real, confirmed follow-ups exists yet to sweep against (see session-memory.ts's own header)`
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

process.exitCode = fail === 0 ? 0 : 1;
