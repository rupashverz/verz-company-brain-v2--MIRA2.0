// 16.F.17 — proves whichever doors are ACTUALLY routing right now resolve
// correctly, against the real `channels` row rather than a constructed one.
// `evals/door-routing.mjs` proved the MECHANISM against a stub before any
// real door routed; this probe re-runs the same real functions against
// whatever is live today, so "does the flipped door actually work" has an
// answer that isn't "trust the eval that predates the flip". Read-only:
// resolveDoor/resolveAgentForDoor/decideAgent, real roster, real
// employee_reaches_assistant() RPC. The classifier step is stubbed, same as
// evals/door-routing.mjs §6, so this costs no model call and CI-shaped
// callers of this file spend no money — pass --live-classifier to use the
// real one instead.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { resolveDoor, resolveChannel } from "../lib/brain/channels.ts";
import { resolveAgentForDoor, loadDepartmentRoster, makeAgentReachCheck } from "../lib/brain/door-agent.ts";
import { decideAgentFromChannelBinding } from "../lib/brain/agent-router.ts";
import { buildSecurityContext } from "../lib/brain/security-context.ts";
import { resolveIdentityFromContext } from "../lib/brain/access.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of fs.readFileSync(path.resolve(here, "../.env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
if (env.NEXT_PUBLIC_SUPABASE_URL !== "https://jevlmkmfchxuwpuehmgy.supabase.co") {
  console.error("REFUSING: not v2");
  process.exit(2);
}
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

const KINDS = ["lark", "api", "web"];
console.log("Live door state:");
for (const kind of KINDS) {
  const door = await resolveDoor(sb, kind, { defaultAgentKey: "mira" });
  if (!door.ok) { console.log(`  ${kind}: REFUSED (${door.reason})`); continue; }
  console.log(`  ${kind}: bound=${JSON.stringify(door.door.boundAgentKey)} gated-as=${door.door.agentKey} dept=${door.door.agentDepartmentKey}`);
}

const routing = [];
for (const kind of KINDS) {
  const door = await resolveDoor(sb, kind, { defaultAgentKey: "mira" });
  if (door.ok && door.door.boundAgentKey === null) routing.push({ kind, door: door.door });
}
if (!routing.length) {
  console.log("\nNo door currently routes — nothing further to prove live.");
  process.exit(0);
}

const { data: ctx } = await sb.rpc("resolve_access_context", {
  p_lark_open_id: null, p_email: "rupash@verzdesign.com", p_assistant_key: null, p_channel_key: null,
});
const identity = resolveIdentityFromContext(ctx ?? {}, { assistantKey: null });

for (const { kind, door } of routing) {
  console.log(`\n=== ${kind} (${door.key}) — genuinely routes, full cascade below ===`);
  const security = buildSecurityContext({
    identity, resolvedTools: undefined, channelKey: door.key, agentKey: door.agentKey,
    departmentKey: door.agentDepartmentKey, origin: "probe-live-door-routing",
  });
  const roster = await loadDepartmentRoster(sb, door.agentDepartmentKey, "mira");
  console.log(`roster: ${roster.map((a) => (a.isDefault ? `${a.key}*` : a.key)).join(" ")}`);

  const cases = [
    ["rule match (ssl)", "when does the ssl certificate for carecorner.org.sg expire?"],
    ["no shape -> undecided/default", "can you help me with something"],
  ];
  for (const [label, question] of cases) {
    const out = await resolveAgentForDoor(security, {
      question,
      boundAgentKey: door.boundAgentKey,
      boundAgentDepartmentKey: door.boundAgentDepartmentKey,
      departmentKey: door.agentDepartmentKey,
      loadRoster: async () => roster,
      reaches: makeAgentReachCheck(sb, identity),
      classify: process.argv.includes("--live-classifier")
        ? undefined
        : { call: async () => ({ content: "ssl" }) },
    });
    console.log(`  [${label}] "${question}" -> ${JSON.stringify(out.ok ? { agentKey: out.agentKey, routed: out.routed, method: out.decision?.method, verdict: out.decision?.verdict } : out)}`);
  }
}

console.log("\nUnrouted doors, confirmed unchanged via the old entry point:");
for (const kind of KINDS) {
  const door = await resolveDoor(sb, kind, { defaultAgentKey: "mira" });
  if (door.ok && door.door.boundAgentKey !== null) {
    const viaOld = await resolveChannel(sb, "mira", kind);
    console.log(`  ${kind}: resolveChannel("mira",...) -> ${viaOld.ok ? viaOld.channel.agentKey : viaOld.reason}`);
  }
}
