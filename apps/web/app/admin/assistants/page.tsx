import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { NewAssistant } from "./new-assistant";
import { requireAdmin } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * Every assistant, and the button that makes the next one.
 *
 * Rupash, repeatedly: "there may be many such agents in future like MIRA, TIRA
 * etc... Think from future and scalable point of view as well so that you need
 * not to change the design later."
 *
 * This page is the test of whether that actually holds. If adding TIRA needs a
 * migration, a new route file or a code change anywhere, the answer is no and
 * the claim was decoration. Everything an assistant is — its channels, tools,
 * groups, prompt, the roles that reach it — is already rows keyed by
 * `assistant_key`, so creating one is an INSERT and the detail page at
 * `[key]` renders it with no new file.
 */
export default async function AssistantsPage() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  const [{ data: assistants }, { data: channels }, { data: tools }, { data: chats }, { data: roleLinks }, { data: roles }] =
    await Promise.all([
      supabase.from("assistants").select("key, name, description, status").order("key"),
      supabase.from("channels").select("assistant_key, kind, status"),
      supabase.from("assistant_tools").select("assistant_key, enabled"),
      supabase.from("assistant_chats").select("assistant_key, status"),
      supabase.from("role_assistants").select("assistant_key, role_key"),
      supabase.from("roles").select("key, name").order("key"),
    ]);

  const count = <T extends { assistant_key: string }>(rows: T[] | null, key: string, pred?: (r: T) => boolean) =>
    (rows ?? []).filter((r) => r.assistant_key === key && (!pred || pred(r))).length;

  const cell: React.CSSProperties = { padding: "12px 14px", borderTop: "1px solid #eee", fontSize: 13 };
  const th: React.CSSProperties = { textAlign: "left", padding: "6px 14px", fontSize: 12, color: "#666", fontWeight: 500 };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Assistants</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 780, lineHeight: 1.6 }}>
        Each one is a set of rows, not a set of files. Adding TIRA needs no migration and no deploy —
        which is the point of keeping every per-assistant thing keyed by assistant rather than
        global.
      </p>

      <table style={{ borderCollapse: "collapse", marginTop: 22, width: "100%", maxWidth: 1000 }}>
        <thead>
          <tr>{["Assistant", "Channels", "Tools", "Groups", "Reachable by", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {(assistants ?? []).map((a) => (
            <tr key={a.key}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <Link href={`/admin/assistants/${a.key}`} style={{ fontWeight: 600, fontSize: 14 }}>
                  {a.name}
                </Link>
                <span
                  style={{ marginLeft: 8, fontSize: 11, color: a.status === "active" ? "#0a7" : "#999" }}
                >
                  {a.status}
                </span>
                <div style={{ color: "#888", fontSize: 12, maxWidth: 380, lineHeight: 1.5, marginTop: 2 }}>
                  {a.description}
                </div>
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {(channels ?? [])
                  .filter((c) => c.assistant_key === a.key)
                  .map((c) => c.kind)
                  .join(", ") || <span style={{ color: "#c80" }}>none</span>}
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {count(tools, a.key, (t) => (t as { enabled: boolean }).enabled)} of {count(tools, a.key)}
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {count(chats, a.key, (c) => (c as { status: string }).status === "approved")} approved
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {count(roleLinks, a.key) || <span style={{ color: "#c80" }}>no roles</span>}
              </td>
              <td style={cell}>
                <Link href={`/admin/assistants/${a.key}`} style={{ fontSize: 12 }}>
                  configure →
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <NewAssistant roles={roles ?? []} existingKeys={(assistants ?? []).map((a) => a.key)} />

      <p style={{ marginTop: 30, fontSize: 12, color: "#888", maxWidth: 780, lineHeight: 1.7 }}>
        A new assistant starts with <strong>no tools and no roles</strong>, which means it can be
        reached by nobody and can read nothing until somebody decides otherwise. That is deliberate:
        an assistant that arrives already able to read client contracts is a security decision made
        by whoever clicked a button, rather than by whoever thought about it.
      </p>
    </>
  );
}
