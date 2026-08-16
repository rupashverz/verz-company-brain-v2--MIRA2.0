#!/usr/bin/env node
/**
 * Tell Rupash something happened, in Lark.
 *
 * Rupash asked for email on backup success or failure. This sends a Lark
 * message instead, which he agreed to (2026-08-16): no email provider exists in
 * this project, and adding one means an account, a verified sending domain and
 * an API key — three dependencies for a notification that lands better in the
 * place he already reads, next to MIRA.
 *
 * The sender is deliberately this one small module, so swapping in email later
 * is a change here and nowhere else.
 *
 * A NOTIFICATION MUST NEVER FAIL THE THING IT IS REPORTING ON. Every failure
 * path returns false and logs; a backup that succeeded and could not be
 * announced is still a backup that succeeded, and turning that into a red
 * workflow run would train everyone to ignore red workflow runs.
 *
 *   import { notifyLark } from "./notify-lark.mjs";
 *   await notifyLark(env, { title: "Backup", ok: true, lines: ["54,664 rows"] });
 */

const LARK_HOST = "https://open.larksuite.com";

async function tenantToken(env) {
  const res = await fetch(`${LARK_HOST}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.LARK_APP_ID, app_secret: env.LARK_APP_SECRET }),
  });
  const json = await res.json();
  if (!json.tenant_access_token) throw new Error(`no token: ${JSON.stringify(json).slice(0, 160)}`);
  return json.tenant_access_token;
}

/**
 * @param env    process env carrying LARK_APP_ID/SECRET and LARK_NOTIFY_OPEN_ID
 * @param report {title, ok, lines[], detail?}
 * @returns true if it was delivered; false, never throwing, if it was not
 */
export async function notifyLark(env, report) {
  const openId = env.LARK_NOTIFY_OPEN_ID;
  if (!openId || !env.LARK_APP_ID || !env.LARK_APP_SECRET) {
    console.warn("[notify] LARK_NOTIFY_OPEN_ID / app credentials not set — nothing sent");
    return false;
  }

  // The state goes FIRST and in words, not as a colour or an emoji alone. This
  // arrives on a phone at one in the morning; "Backup FAILED" has to be legible
  // from a notification preview without opening anything.
  const head = report.ok ? `✅ ${report.title} OK` : `🔴 ${report.title} FAILED`;
  const body = [head, ...(report.lines ?? [])];
  if (report.detail) body.push("", String(report.detail).slice(0, 800));

  try {
    const token = await tenantToken(env);
    const res = await fetch(`${LARK_HOST}/open-apis/im/v1/messages?receive_id_type=open_id`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        receive_id: openId,
        msg_type: "text",
        content: JSON.stringify({ text: body.join("\n") }),
      }),
    });
    const json = await res.json();
    if (json.code !== 0) {
      console.warn(`[notify] Lark refused: ${JSON.stringify(json).slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (err) {
    // Swallowed on purpose — see the header. The caller's own exit code is what
    // reports the real outcome.
    console.warn(`[notify] could not send: ${String(err).slice(0, 200)}`);
    return false;
  }
}
