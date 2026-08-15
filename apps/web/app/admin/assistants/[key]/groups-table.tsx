"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Chat {
  chat_id: string;
  name: string | null;
  status: string;
  added_by_open_id: string | null;
  added_by_name: string | null;
  added_at: string;
  message_count: number;
  last_message_at: string | null;
  note: string | null;
}

/**
 * Approve or block a group, without SQL.
 *
 * The enforcement shipped before this screen did, which meant the only way to
 * approve a group was a hand-written UPDATE. That is exactly the thing Rupash
 * said he did not want — "should be easy and should not be very complicated for
 * super admin (me) to manage it."
 *
 * Approving a chat MIRA has already left does not put it back: Lark has no API
 * for a bot to add itself to an existing group, and there should not be one.
 * So the flow is deliberately "approve, then re-add" — and the join handler
 * checks for an existing approval FIRST, so the re-add is what makes it stick
 * whoever performs it.
 */
export function GroupsTable({
  assistantKey,
  assistantName,
  chats,
}: {
  assistantKey: string;
  assistantName: string;
  chats: Chat[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(action: string, chatId: string) {
    setBusy(chatId);
    setError(null);
    try {
      const res = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, assistantKey, chatId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!chats.length) {
    return (
      <p style={{ color: "#999", fontSize: 13, marginTop: 14 }}>
        {assistantName} isn&apos;t in any group chats yet.
      </p>
    );
  }

  const cell: React.CSSProperties = { padding: "9px 12px", borderTop: "1px solid #eee", fontSize: 13 };

  return (
    <>
      {error && <div style={{ color: "#b00", fontSize: 13, margin: "10px 0" }}>{error}</div>}
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 900 }}>
        <thead>
          <tr>
            {["Group", "Status", "Added by", "Messages", "", ""].map((h, i) => (
              <th
                key={i}
                style={{ textAlign: "left", padding: "6px 12px", fontSize: 12, color: "#666", fontWeight: 500 }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {chats.map((c) => (
            <tr key={c.chat_id}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <strong>{c.name ?? "(unnamed group)"}</strong>
                <div
                  style={{ color: "#aaa", fontSize: 11, fontFamily: "ui-monospace, monospace" }}
                  title={c.chat_id}
                >
                  {c.chat_id.slice(0, 22)}…
                </div>
                {c.note && (
                  <div style={{ color: "#888", fontSize: 11, marginTop: 3, maxWidth: 340, lineHeight: 1.5 }}>
                    {c.note}
                  </div>
                )}
              </td>
              <td style={{ ...cell, color: c.status === "approved" ? "#0a7" : "#b00" }}>{c.status}</td>
              <td style={{ ...cell, color: "#666" }}>
                {c.added_by_name ?? (
                  <span title={c.added_by_open_id ?? ""} style={{ color: "#999" }}>
                    {c.added_by_open_id ? "not in the directory" : "—"}
                  </span>
                )}
                <div style={{ color: "#aaa", fontSize: 11 }}>{c.added_at.slice(0, 10)}</div>
              </td>
              <td style={{ ...cell, color: "#666" }}>
                {c.message_count}
                {c.last_message_at && (
                  <div style={{ color: "#aaa", fontSize: 11 }}>
                    last {c.last_message_at.slice(0, 10)}
                  </div>
                )}
              </td>
              <td style={cell}>
                <button
                  disabled={busy === c.chat_id}
                  onClick={() => send(c.status === "approved" ? "block_chat" : "approve_chat", c.chat_id)}
                  title={
                    c.status === "approved"
                      ? `Stop ${assistantName} answering here. It stays in the chat but refuses every question.`
                      : `Allow ${assistantName} here. If it already left, add it back after approving.`
                  }
                  style={{
                    fontSize: 12,
                    padding: "4px 12px",
                    borderRadius: 4,
                    border: "1px solid #ddd",
                    background: c.status === "approved" ? "#fff" : "#111",
                    color: c.status === "approved" ? "#b00" : "#fff",
                    cursor: "pointer",
                  }}
                >
                  {busy === c.chat_id ? "…" : c.status === "approved" ? "Block" : "Approve"}
                </button>
              </td>
              <td style={cell}>
                <button
                  disabled={busy === c.chat_id}
                  onClick={() => send("forget_chat", c.chat_id)}
                  title="Remove the row entirely. The group is refused again, as an unknown group always is."
                  style={{ border: "none", background: "none", color: "#aaa", cursor: "pointer", fontSize: 12 }}
                >
                  forget
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: "#888", marginTop: 12, maxWidth: 720, lineHeight: 1.6 }}>
        Approving a group that {assistantName} already left does not put it back — Lark has no way for a
        bot to add itself. Approve it here, then add {assistantName} to the chat again; the second add
        sticks, whoever does it.
      </p>
    </>
  );
}
