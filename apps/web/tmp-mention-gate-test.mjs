// Temporary: prove the group mention gate. Deleted after use.
import { readFileSync } from "node:fs";

const env = { ...process.env };
for (const line of readFileSync(new URL("./.env.local", import.meta.url), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !env[m[1]]) env[m[1]] = m[2].trim();
}

const URL_ = "https://verz-company-brain.vercel.app/api/integrations/lark/webhook";
const token = env.LARK_VERIFICATION_TOKEN;

async function post(label, mentions) {
  const body = {
    schema: "2.0",
    header: { event_id: `test-${label}-${Date.now()}`, event_type: "im.message.receive_v1", token },
    event: {
      sender: { sender_id: { open_id: "ou_fake_sender_for_test" } },
      message: {
        message_id: `om_fake_${label}`,
        chat_id: "oc_fake_chat_for_test",
        chat_type: "group",
        message_type: "text",
        content: JSON.stringify({ text: "@_user_1 29681 - Routine MainTenance 30458 - Routine maintenance" }),
        mentions,
      },
    },
  };
  const r = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  console.log(`${label} -> ${r.status} ${(await r.text()).slice(0, 160)}`);
}

// Rupash's exact case: a group message that @-mentions somebody else.
await post("mentions-someone-else", [
  { key: "@_user_1", name: "Poonam Gaba", id: { open_id: "ou_some_other_person" } },
]);
// And one with no mentions at all.
await post("no-mentions", []);

// THE OPPOSITE CHECK, which matters more: MIRA's real open_id must still get
// through the gate. The fake chat_id then trips the group-approval check, and
// "chat_not_approved" is the proof the mention gate passed it along.
await post("mentions-MIRA", [
  { key: "@_user_1", name: "MIRA", id: { open_id: "ou_828764e88e6eccc1633458d7e3925009" } },
]);
