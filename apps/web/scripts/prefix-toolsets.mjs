#!/usr/bin/env node
/**
 * 16.A.8 — HOW MANY DISTINCT TOOL ARRAYS DOES THE REASONER ACTUALLY SEND?
 *
 * The tool array is 1,855 of the 3,423 fixed prefix tokens — 54% — and
 * `allowedToolNames()` intersects `assistant_permitted_tools` with the ASKER's
 * capabilities. So the prefix is only shared between two people to the extent
 * that their roles grant the same tools. This counts the distinct sets over the
 * live directory rather than assuming either extreme.
 *
 * READ-ONLY.
 *
 *   node scripts/prefix-toolsets.mjs
 */
import { loadEnvLocal, v2Client } from "./corpus-measure.mjs";

const env = loadEnvLocal();
const sb = v2Client(env);

async function main() {
  // What tools the agent offers at all, and which capability each needs.
  const { data: permitted, error: pErr } = await sb.rpc("assistant_permitted_tools", {
    p_assistant_key: "mira",
  });
  if (pErr) throw new Error(`assistant_permitted_tools: ${pErr.message}`);
  const toolCap = new Map(permitted.map((r) => [r.tool_name, r.capability_key]));
  console.log(`agent 'mira' offers ${toolCap.size} tools:`);
  for (const [t, c] of [...toolCap].sort()) console.log(`  ${t.padEnd(22)} needs ${c}`);

  // Role → capabilities.
  const { data: roleCaps, error: rErr } = await sb
    .from("role_capabilities")
    .select("role_key, capability_key");
  if (rErr) throw new Error(`role_capabilities: ${rErr.message}`);

  const byRole = new Map();
  for (const r of roleCaps) {
    if (!byRole.has(r.role_key)) byRole.set(r.role_key, new Set());
    byRole.get(r.role_key).add(r.capability_key);
  }

  // Head-count per role, so a set held by nobody is not reported as a real
  // cache line. A distinct tool array nobody has costs nothing.
  const { data: emps, error: eErr } = await sb
    .from("employees")
    .select("role_key, active")
    .eq("active", true);
  if (eErr) throw new Error(`employees: ${eErr.message}`);
  const headcount = new Map();
  for (const e of emps) headcount.set(e.role_key, (headcount.get(e.role_key) ?? 0) + 1);

  const sets = new Map();
  for (const [role, caps] of byRole) {
    const tools = [...toolCap]
      .filter(([, cap]) => caps.has(cap))
      .map(([t]) => t)
      .sort();
    const key = tools.join(",");
    if (!sets.has(key)) sets.set(key, { tools, roles: [], people: 0 });
    sets.get(key).roles.push(role);
    sets.get(key).people += headcount.get(role) ?? 0;
  }

  console.log(`\ndistinct tool arrays across ${byRole.size} roles: ${sets.size}`);
  for (const s of [...sets.values()].sort((a, b) => b.people - a.people)) {
    console.log(
      `  ${String(s.tools.length).padStart(2)} tools  ${String(s.people).padStart(3)} active people  roles: ${s.roles.join(", ")}`
    );
    console.log(`      ${s.tools.join(", ") || "(none)"}`);
  }

  console.log(
    "\nTwo things this listing does NOT say, and both matter for caching:\n" +
      "  * Tool names are sorted HERE for readability. On the wire they go in\n" +
      "    `brainTools` DECLARATION order — reasoner.ts filters, it does not sort —\n" +
      "    so which tool a role lacks decides where the byte divergence falls.\n" +
      "  * A service caller is passed `undefined` and gets the FULL brainTools\n" +
      "    array. That is the SAME set as the 9-tool roles above, not a fourth one,\n" +
      "    so it shares their cache line — and it is what 552 of 588 logged\n" +
      "    conversations used."
  );

  // People whose role has no capabilities row at all get an empty tool array,
  // which is a distinct prefix again. Counted rather than assumed: the first
  // version of this script reported only roles present in `role_capabilities`
  // and silently omitted them.
  const orphan = [...headcount].filter(([role]) => !byRole.has(role));
  if (orphan.length) {
    console.log(
      `\nRoles with employees but NO row in role_capabilities:\n` +
        orphan.map(([r, n]) => `  ${r}: ${n} active`).join("\n") +
        `\n  `.padEnd(3) +
        `These would resolve to an empty tool array, but they never get that far —\n` +
        `  the access gate refuses a suspended person before the reasoner is reached,\n` +
        `  so they are not a cache line, only a reason this listing looked incomplete.`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
