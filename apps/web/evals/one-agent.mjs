/**
 * 0178/0179 — ONE AGENT BEHIND ONE DOOR, asserted as a live property.
 *
 *   node evals/one-agent.mjs
 *
 * Rupash, 2026-08-30: *"Drop the agent layer entirely — one MIRA,
 * specialisation lives purely in tools ... which means the channel is MIRA
 * (Door through lark) and MIRA will then look the specilists."*
 *
 * The migrations made that true. This is what keeps it true, and it exists
 * because the previous state was ALSO once asserted and quietly stopped
 * holding: `evals/door-routing.mjs` §1 asserts all three doors carry
 * `assistant_key = 'mira'`, and by 2026-08-26 `mira-lark` was NULL and
 * routing eight agents. A property that is only true when someone remembers
 * is not a property.
 *
 * ── WHAT IT GUARDS, AND WHY EACH ONE IS HERE ────────────────────────────────
 *
 * §1  ONE ACTIVE AGENT. The confusion Rupash reported was the roster itself —
 *     eight agents whose tool sets were 73-85% identical. Counted, not listed,
 *     so an agent added by a later migration fails this rather than slipping
 *     past a hardcoded set of seven.
 *
 * §2  NO UNBOUND DOOR. This is the whole switch. `route.ts` gates fan-out on
 *     `!channel.boundAgentKey` and `door-agent.ts` gates the routing cascade
 *     on the same field, so ONE null binding turns both mechanisms back on —
 *     no deploy, no code change, nothing on screen to say so. That is exactly
 *     how they were turned on in the first place.
 *
 * §3  MIRA LOSES NOBODY ANYTHING. The collapse is only safe because every
 *     specialist's tool set was a proper subset of hers. If a future tool is
 *     granted to a retired agent and not to mira, it is unreachable — and it
 *     fails SILENTLY, as a tool simply never offered rather than as an error.
 *
 * §4  AND SHE CAN ACTUALLY BE OFFERED THEM. `tool_sources` is ALL-not-ANY
 *     (0117): a tool whose connections the agent does not hold is REFUSED at
 *     the moment of use, and a tool with NO `tool_sources` row is refused
 *     outright. Both are the shape that left `website_360` declared, granted
 *     and dead.
 *
 * §5  THE HISTORY SURVIVED. 123 real answers carry a retired agent's key.
 *     `ai_conversations.assistant_key` has no FK precisely so it can (0092),
 *     and this asserts the benefit was actually taken.
 *
 * ── §2 IS CHECKED IN THE DATABASE *AND* IN THE ROUTE, DELIBERATELY ──────────
 *
 * The binding is data; what the binding CONTROLS is code. A future refactor
 * could move the fan-out gate off `boundAgentKey` onto something else, and
 * every database assertion here would still pass while fan-out ran again. So
 * §2b reads `route.ts` as text — the same thing `door-routing.mjs` and
 * `permission-order.mjs` do, and for the same reason: a Next.js route handler
 * imports `next/server` and a dozen `@/lib` aliases, so an eval cannot call
 * it. Text can prove this ordering; it cannot prove behaviour, and it is
 * labelled as the weaker check it is.
 *
 * Live: needs Supabase credentials. Self-skips under GATE_OFFLINE=1, where
 * `loadEnvLocal()` returns nothing — the same shape as every other live suite
 * in `npm run gate`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROUTE_PATH = path.resolve(here, "../app/api/brain/ask/route.ts");

let pass = 0;
let fail = 0;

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

console.log("ONE AGENT, ONE DOOR — 0178/0179");
console.log("═".repeat(78));

const env = loadEnvLocal();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("\n  SKIPPED — no Supabase credentials (GATE_OFFLINE or CI).");
  process.exit(0);
}
const sb = v2Client(env);

/** Destructures `error` on every read — a bad column name returns an error, not a partial result. */
async function rows(table, columns) {
  const { data, error } = await sb.from(table).select(columns);
  if (error) throw new Error(`${table}: ${error.message}`);
  return data ?? [];
}

// ── §1 — one active agent ────────────────────────────────────────────────────
section("§1  The roster holds exactly one active agent");

const assistants = await rows("assistants", "key, status");
const active = assistants.filter((a) => a.status === "active").map((a) => a.key).sort();
ok(
  "exactly one agent is active",
  active.length === 1,
  `active: ${active.join(", ") || "(none)"} · retired: ${assistants.length - active.length}`
);
ok("and it is mira", active.length === 1 && active[0] === "mira", `found "${active[0] ?? "(none)"}"`);

// ── §2 — no unbound door ─────────────────────────────────────────────────────
section("§2  No door routes — the single switch that turns the agent layer back on");

const channels = await rows("channels", "key, assistant_key, kind");
const unbound = channels.filter((c) => !c.assistant_key).map((c) => c.key);
ok(
  "every channel names an agent",
  unbound.length === 0,
  unbound.length ? `UNBOUND (routing + fan-out live): ${unbound.join(", ")}` : `${channels.length} doors, all bound`
);

const activeSet = new Set(active);
const stranded = channels.filter((c) => c.assistant_key && !activeSet.has(c.assistant_key));
ok(
  "no door points at a retired agent",
  stranded.length === 0,
  stranded.map((c) => `${c.key} -> ${c.assistant_key}`).join(", ") || "none"
);

// §2b — the weaker, text-level half. See this file's header.
const route = fs.readFileSync(ROUTE_PATH, "utf8");
const spanCallIndex = route.indexOf("detectAgentSpan(");
const gateIndex = route.indexOf("!channel.boundAgentKey");
ok(
  "route.ts still gates fan-out on the door being UNBOUND",
  gateIndex !== -1 && spanCallIndex !== -1 && gateIndex < spanCallIndex,
  gateIndex === -1
    ? "the `!channel.boundAgentKey` guard is gone — binding a door may no longer stop fan-out"
    : "detectAgentSpan() is reached only when no agent is bound"
);

// ── §3 — mira holds every tool ───────────────────────────────────────────────
section("§3  MIRA holds every tool any agent holds");

const tools = (await rows("assistant_tools", "assistant_key, tool_name, enabled, permission_key")).filter(
  (t) => t.enabled
);
const miraTools = new Set(tools.filter((t) => t.assistant_key === "mira").map((t) => t.tool_name));
const allTools = new Set(tools.map((t) => t.tool_name));
const unreachable = [...allTools].filter((t) => !miraTools.has(t)).sort();
ok(
  "no tool is granted to a retired agent and withheld from mira",
  unreachable.length === 0,
  unreachable.length ? `UNREACHABLE: ${unreachable.join(", ")}` : `mira holds all ${allTools.size}`
);

const byTool = new Map();
for (const t of tools) {
  if (!byTool.has(t.tool_name)) byTool.set(t.tool_name, new Set());
  byTool.get(t.tool_name).add(String(t.permission_key));
}
const splitKeys = [...byTool.entries()].filter(([, s]) => s.size > 1);
ok(
  "every tool is granted under one permission key",
  splitKeys.length === 0,
  splitKeys.map(([t, s]) => `${t}=${[...s].join("/")}`).join(", ") || "no tool is gated two ways"
);

// ── §4 — and none of them would be refused ───────────────────────────────────
section("§4  tool_sources is ALL-not-ANY — every tool mira holds can be offered");

const sources = await rows("tool_sources", "tool_name, connection_key");
const needed = new Map();
for (const s of sources) {
  if (!needed.has(s.tool_name)) needed.set(s.tool_name, []);
  needed.get(s.tool_name).push(s.connection_key);
}
const miraConn = new Set(
  (await rows("assistant_sources", "assistant_key, connection_key"))
    .filter((r) => r.assistant_key === "mira")
    .map((r) => r.connection_key)
);

const undeclared = [...miraTools].filter((t) => !needed.has(t)).sort();
ok(
  "every tool mira holds declares its sources",
  undeclared.length === 0,
  undeclared.length ? `no tool_sources row, so REFUSED: ${undeclared.join(", ")}` : `${miraTools.size} tools declared`
);

const shortfall = [...miraTools]
  .filter((t) => needed.has(t))
  .map((t) => ({ t, gap: needed.get(t).filter((c) => !miraConn.has(c)) }))
  .filter((x) => x.gap.length);
ok(
  "mira holds every connection those tools touch",
  shortfall.length === 0,
  shortfall.map((x) => `${x.t} missing ${x.gap.join("+")}`).join("; ") ||
    `connections: ${[...miraConn].sort().join(", ")}`
);

// ── §5 — the history survived ────────────────────────────────────────────────
section("§5  Retiring an agent did not remove its history");

const { count, error: histErr } = await sb
  .from("ai_conversations")
  .select("assistant_key", { count: "exact", head: true })
  .not("assistant_key", "is", null)
  .neq("assistant_key", "mira");
if (histErr) throw new Error(`ai_conversations: ${histErr.message}`);
ok(
  "answers attributed to retired agents are still readable",
  (count ?? 0) > 0,
  `${count} conversation(s) — ai_conversations.assistant_key carries no FK, by design (0092)`
);

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
process.exitCode = fail === 0 ? 0 : 1;
