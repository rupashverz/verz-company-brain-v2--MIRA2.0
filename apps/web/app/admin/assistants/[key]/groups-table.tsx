"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ChatMembers } from "./chat-members";
import { EmptyState } from "@/components/ui/section";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { whenDate } from "@/lib/ui";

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
    return <EmptyState title={`${assistantName} isn’t in any group chats yet`} />;
  }

  return (
    <>
      {error && (
        <div
          role="alert"
          className="mb-3 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <TableWrap className="max-w-4xl">
        <Table>
          <THead>
            <tr>
              {["Group", "Status", "Added by", "Messages", ""].map((h, i) => (
                <TH key={i}>{h}</TH>
              ))}
            </tr>
          </THead>
          <TBody>
            {chats.map((c) => (
              <TR key={c.chat_id}>
                <TD>
                  <div className="font-medium">{c.name ?? "(unnamed group)"}</div>
                  <div className="font-mono text-[11px] text-muted-foreground/70" title={c.chat_id}>
                    {c.chat_id.slice(0, 22)}…
                  </div>
                  {c.note && (
                    <p className="mt-1 max-w-[340px] text-[11px] leading-relaxed text-muted-foreground">
                      {c.note}
                    </p>
                  )}
                  {/* 2.4.4.3 — under the group's own name, because it is a
                      fact ABOUT this group rather than an action on it, and
                      because the approve/block buttons are what the trailing
                      cell is for. */}
                  <ChatMembers chatId={c.chat_id} chatName={c.name ?? "this group"} />
                </TD>
                <TD>
                  <Badge tone={c.status === "approved" ? "success" : "danger"}>{c.status}</Badge>
                </TD>
                <TD className="text-muted-foreground">
                  {c.added_by_name ?? (
                    <span title={c.added_by_open_id ?? ""} className="text-muted-foreground/70">
                      {c.added_by_open_id ? "not in the directory" : "—"}
                    </span>
                  )}
                  <div className="text-[11px] text-muted-foreground/70">{whenDate(c.added_at)}</div>
                </TD>
                <TD className="text-muted-foreground">
                  <span className="tabular">{c.message_count}</span>
                  {c.last_message_at && (
                    <div className="text-[11px] text-muted-foreground/70">
                      last {whenDate(c.last_message_at)}
                    </div>
                  )}
                </TD>
                {/* 2.11.2.6 — ONE TRAILING ACTIONS CELL, not a column each.
                    The two actions were already both `Button`s; what made them
                    read as "a Block button here and a bare Forget link there"
                    was living in separate cells, which also cost the table a
                    column of permanent whitespace on every row. Same order and
                    the same variants — the destructive-ish one is still
                    outline/ghost and still colour-coded — so nothing about what
                    they DO changes, only where they sit. */}
                <TD>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      size="sm"
                      variant={c.status === "approved" ? "outline" : "default"}
                      disabled={busy === c.chat_id}
                      onClick={() => send(c.status === "approved" ? "block_chat" : "approve_chat", c.chat_id)}
                      title={
                        c.status === "approved"
                          ? `Stop ${assistantName} answering here. It stays in the chat but refuses every question.`
                          : `Allow ${assistantName} here. If it already left, add it back after approving.`
                      }
                      className={c.status === "approved" ? "text-danger" : undefined}
                    >
                      {busy === c.chat_id ? "…" : c.status === "approved" ? "Block" : "Approve"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === c.chat_id}
                      onClick={() => send("forget_chat", c.chat_id)}
                      title="Remove the row entirely. The group is refused again, as an unknown group always is."
                      className="text-muted-foreground"
                    >
                      Forget
                    </Button>
                  </div>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>
      <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Approving a group that {assistantName} already left does not put it back — Lark has no way for
        a bot to add itself. Approve it here, then add {assistantName} to the chat again; the second
        add sticks, whoever does it.
      </p>
    </>
  );
}
