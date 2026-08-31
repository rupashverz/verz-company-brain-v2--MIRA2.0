/**
 * 16.F.29 — A LARK THREAD CARRIES ITS OWN CONTEXT FORWARD.
 *
 *   node evals/lark-thread-context.mjs
 *
 * Rupash, 2026-08-31: *"when we asked the question from MIRA and MIRA replied
 * and then when we again reply in the same thread than MIRA lost the context
 * so we need you to check and see how to fix it."*
 *
 * ── WHAT WAS ACTUALLY BROKEN, BECAUSE IT WAS NOT THE MEMORY ────────────────
 *
 * Session memory has worked since 16.E.17. `resolveSessionMemory()` takes an
 * `explicitPreviousConversationId`, and `/api/brain/ask` accepts
 * `previousConversationId` in its body. The Lark webhook posted
 * `{question, channel, employeeExternalId}` and never sent it — so every Lark
 * follow-up fell through to the IMPLICIT lookup: same person, same channel,
 * within `SESSION_WINDOW_MINUTES` (15). Replying to a thread an hour later is
 * ordinary chat behaviour, and past that window MIRA answered cold.
 *
 * **A working feature nobody was calling.** Same shape as `client.money`
 * gating nothing and the three `channels.config` keys with no reader: the
 * machinery reads as present, so nobody thinks to check the caller.
 *
 * ── THE ASSERTION THAT MATTERS MOST IS §3, THE ORDERING ────────────────────
 *
 * A thread's third question must continue the SECOND answer. Lark's `root_id`
 * points at the thread OPENER for every reply in it, so the obvious lookup —
 * match the root, take what you find — returns the FIRST turn every time.
 * That bug would be invisible: MIRA would carry context forward, just the
 * wrong context, confidently, two turns stale. Worse than the bug being
 * fixed, and it would read as a working feature.
 *
 * §3 seeds a real three-turn thread and asserts the NEWEST turn wins. It
 * writes to `lark_events` and deletes what it wrote; ids are prefixed
 * `evaltest:` and the chat id is fictional, so nothing collides with a real
 * event even if cleanup fails.
 *
 * The live half self-skips without credentials.
 */
import { loadEnvLocal } from "../scripts/corpus-measure.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const env = loadEnvLocal();
let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.resolve(here, "..", p), "utf8");

console.log("LARK THREAD CONTEXT — 16.F.29");
console.log("═".repeat(78));

// ── §1 — the door actually sends it ────────────────────────────────────────
section("§1  The webhook sends previousConversationId, and stores what it gets");

const hook = read("app/api/integrations/lark/webhook/route.ts");

// ── THE WEBHOOK HAS TWO ANSWERING PATHS, AND ONLY ONE OF THEM RUNS ─────────
//
// 16.F.29.10. The first version of this fix was wired into the BLOCKING path
// and the streamed branch `return`s before ever reaching it — so in
// production the fix did nothing at all, and this eval PASSED, because the
// code it asserts on was present in the file. Present in the file is not the
// same as reached at runtime.
//
// `channels.ts` reads `stream_to_card` as `!== false`, i.e. **ON unless
// explicitly disabled**, so the streamed branch is the live one. Every
// assertion below therefore names WHICH path it is about.
const streamAt = hook.indexOf("The streamed branch, when a card is standing by");
const lookupAt = hook.indexOf("THE THREAD'S OWN PREVIOUS TURN");

ok(
  "the thread lookup runs BEFORE the path split, so both paths get it",
  lookupAt > 0 && streamAt > 0 && lookupAt < streamAt,
  "the streamed branch returns early; anything below it is unreachable when streaming is on"
);
ok(
  "the STREAMED branch (the live one) is handed previousConversationId",
  /assistantName: ASSISTANT_NAME,[\s\S]{0,600}previousConversationId,/.test(hook),
  "stream_to_card defaults to ON, so this is the path real questions take"
);
ok(
  "…and the BLOCKING fallback sends it too",
  /body: JSON\.stringify\(\{[\s\S]{0,500}previousConversationId/.test(hook),
  "a channel can turn streaming off with no deploy, and the fallback must not lose the thread"
);

// THE OTHER HALF, AND THE ONE THAT SILENTLY NEUTERS THE FIX. Without writing
// conversation_id back, the lookup can never match anything and the change
// becomes a query that always returns null — which passes any test that only
// checks the code does not crash. Asserted on BOTH paths for the same reason
// as above: getting it right in one is exactly the bug that happened.
ok(
  "the STREAMED branch records conversation_id on the event",
  /conversation_id: outcome\.conversationId/.test(hook),
  "without this the lookup matches nothing, forever, on the path that runs"
);
ok(
  "…and the BLOCKING branch records it too",
  /conversation_id: payload\.conversationId/.test(hook),
  ""
);
// The stream module has to carry the id back out rather than dropping it —
// it was already reading it for the rating buttons and discarding it, which
// is what made the whole thing possible.
const streamSrc = read("lib/integrations/lark-answer-stream.ts");
ok(
  "the stream module returns the conversation id to its caller",
  /kind: "answered",[\s\S]{0,400}conversationId,/.test(streamSrc) &&
    /conversationId: string \| null;/.test(streamSrc),
  "it was read for the buttons and then thrown away"
);
ok(
  "…and forwards previousConversationId to /api/brain/ask",
  /previousConversationId: req\.previousConversationId/.test(streamSrc),
  ""
);
ok(
  "the thread root is resolved ONCE for the whole handler",
  (hook.match(/root_id \?\? message\??\.?parent_id/g) ?? []).length === 1,
  "two copies of 'what thread is this' would eventually disagree"
);
ok(
  "the lookup destructures `error`",
  /const \{ data: priorTurn, error: priorErr \}/.test(hook),
  "PostgREST returns null data on a bad column, and that reads as 'no previous turn'"
);
ok(
  "…and orders by recency, DESCENDING",
  /order\("created_at", \{ ascending: false \}\)[\s\S]{0,120}limit\(1\)/.test(hook),
  "ascending here would answer every follow-up against the thread's FIRST turn"
);

// ── §2 — the receiving end already existed ─────────────────────────────────
section("§2  This is wiring, not new machinery");

const askRoute = read("app/api/brain/ask/route.ts");
ok(
  "ask accepts previousConversationId",
  /previousConversationId\?: string;/.test(askRoute),
  "16.E.17 built it; nothing was calling it"
);
ok(
  "…and passes it to resolveSessionMemory as the explicit id",
  /explicitPreviousConversationId: body\.previousConversationId/.test(askRoute),
  ""
);

// THE EXPLICIT PATH IS NOT TIME-BOUNDED, AND THAT IS THE FIX. The implicit
// lookup applies `sessionWindowStart`; the explicit one looks up that exact
// conversation. A thread reply is the person SAYING this continues that, so
// it needs no 15-minute guess. Asserted against the source because if a
// window were ever added to the explicit branch, this fix would stop working
// for exactly the case it was built for, and nothing else would say so.
const memSrc = read("lib/brain/session-memory.ts");
const explicitStart = memSrc.indexOf("if (opts.explicitPreviousConversationId)");
const explicitBranch = explicitStart < 0 ? "" : memSrc.slice(explicitStart, memSrc.indexOf("} else {", explicitStart));
ok(
  "the explicit branch applies NO time window",
  explicitBranch.length > 0 && !/sessionWindowStart/.test(explicitBranch),
  "a thread reply an hour later is ordinary chat, not a stale follow-up"
);
ok(
  "…while the identity gate still runs on it",
  /if \(candidate\.employeeId !== current\.employeeId\) return null;/.test(memSrc),
  "an explicit id is not a way past the security check — 16.E.17.2"
);

// ── §3 — LIVE: a real three-turn thread resolves to the NEWEST turn ────────
section("§3  LIVE — the newest turn in a thread wins, not the opener");

const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.log("  SKIPPED — no Supabase credentials (GATE_OFFLINE or CI).");
} else {
  const ref = url.match(/https:\/\/([a-z]+)\./)?.[1];
  if (ref !== "jevlmkmfchxuwpuehmgy") {
    // This section WRITES. CLAUDE.md's rule for any script that writes to a
    // database: assert the target first, refuse otherwise.
    console.log(`  REFUSING — this seeds rows, and the target is ${ref}, not v2.`);
    process.exitCode = 2;
  } else {
    const rest = (p, init = {}) =>
      fetch(`${url}/rest/v1/${p}`, {
        ...init,
        headers: {
          apikey: key,
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });

    const CHAT = "evaltest_chat_16F29";
    const ROOT = "evaltest_msg_root";
    const rows = [
      // The opener. Its OWN thread_root_id is null, so it is findable only by
      // message_id — the asymmetry that makes the query need both branches.
      {
        event_id: "evaltest:t1", chat_id: CHAT, message_id: ROOT, thread_root_id: null,
        conversation_id: "11111111-1111-4111-8111-111111111111", status: "answered",
        created_at: "2026-08-31T10:00:00Z",
      },
      {
        event_id: "evaltest:t2", chat_id: CHAT, message_id: "evaltest_msg_2", thread_root_id: ROOT,
        conversation_id: "22222222-2222-4222-8222-222222222222", status: "answered",
        created_at: "2026-08-31T10:05:00Z",
      },
      // Newest in this thread, and the one a third question must continue.
      {
        event_id: "evaltest:t3", chat_id: CHAT, message_id: "evaltest_msg_3", thread_root_id: ROOT,
        conversation_id: "33333333-3333-4333-8333-333333333333", status: "answered",
        created_at: "2026-08-31T10:09:00Z",
      },
      // A DIFFERENT thread in the SAME chat, newer than all of them. If the
      // query ever loses its thread predicate, this row is what catches it —
      // without it, a broken query would still return "a recent turn" and
      // look like it worked.
      {
        event_id: "evaltest:other", chat_id: CHAT, message_id: "evaltest_msg_other",
        thread_root_id: "evaltest_other_root",
        conversation_id: "99999999-9999-4999-8999-999999999999", status: "answered",
        created_at: "2026-08-31T10:30:00Z",
      },
    ];

    const cleanup = () => rest("lark_events?event_id=like.evaltest%3A*", { method: "DELETE" });
    await cleanup();

    const ins = await rest("lark_events", { method: "POST", body: JSON.stringify(rows) });
    if (!ins.ok) {
      ok("seed the thread", false, `insert failed: ${ins.status} ${await ins.text()}`);
    } else {
      // The EXACT query shape the webhook runs.
      const res = await rest(
        `lark_events?select=conversation_id,created_at&chat_id=eq.${CHAT}` +
          `&or=(thread_root_id.eq.${ROOT},message_id.eq.${ROOT})` +
          "&conversation_id=not.is.null&order=created_at.desc&limit=1"
      );
      const found = res.ok ? await res.json() : null;

      ok(
        "the query runs at all",
        res.ok,
        res.ok ? "the .or() + not-null combination is valid PostgREST" : `HTTP ${res.status}`
      );
      ok(
        "it resolves to the NEWEST turn in the thread",
        found?.[0]?.conversation_id === "33333333-3333-4333-8333-333333333333",
        `got ${found?.[0]?.conversation_id ?? "nothing"} — turn 1 here would be the ordering bug`
      );
      ok(
        "…and not the other thread in the same chat, though that one is newer",
        found?.[0]?.conversation_id !== "99999999-9999-4999-8999-999999999999",
        "proves the thread predicate does work, rather than the ordering alone"
      );

      // A thread whose only prior turn is its opener must still resolve — by
      // message_id, since the opener's own thread_root_id is null. This is
      // the SECOND message in a thread, which is the most common follow-up
      // there is, so a gap here would look like the fix having done nothing.
      const openerOnly = await rest(
        `lark_events?select=conversation_id&chat_id=eq.${CHAT}` +
          "&or=(thread_root_id.eq.evaltest_msg_nothing,message_id.eq." + ROOT + ")" +
          "&conversation_id=not.is.null&order=created_at.desc&limit=1"
      );
      const opener = openerOnly.ok ? await openerOnly.json() : null;
      ok(
        "a thread with only its opener is found by message_id",
        opener?.[0]?.conversation_id === "11111111-1111-4111-8111-111111111111",
        "the second message in a thread is the most common follow-up of all"
      );
    }

    await cleanup();
    const left = await rest("lark_events?select=event_id&event_id=like.evaltest%3A*");
    const remaining = left.ok ? await left.json() : [{ event_id: "unknown" }];
    ok(
      "every seeded row is removed again",
      Array.isArray(remaining) && remaining.length === 0,
      remaining.length ? `${remaining.length} left behind` : "lark_events is back as it was"
    );
  }
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
