"use client";

import { useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";

/**
 * MIRA-Web — the same assistant as MIRA in Lark, in a browser.
 *
 * It replaces a Client-360 lookup form that required the exact company name,
 * which Rupash put plainly: "MIRA-Web need to key In company name only which
 * we may not remember." That form was a Phase-1 smoke test that never got
 * replaced, and it made the web channel look like a different, worse product
 * than the Lark one when it is meant to be the same assistant through a
 * different door.
 *
 * Same endpoint, same reasoner, same tools, same permissions — the only
 * difference is that `channel: "web_ui"` scopes any channel-specific
 * adjustments to mira-web.
 */

interface Turn {
  role: "you" | "mira";
  text: string;
  latencyMs?: number;
  /** Needed to rate the answer; null when the conversation failed to log. */
  conversationId?: string | null;
  /** What this person rated it, once they have. */
  rating?: 1 | -1;
  /** 16.A.4 — this answer is still arriving. */
  streaming?: boolean;
  /**
   * 16.A.4 — what the run is doing while it has written nothing yet.
   *
   * The wait is not one thing. A question spends most of it in tool rounds
   * where the model has produced no prose at all, and CLAUDE.md's LATENCY
   * section is blunt about the cost of that: 96% of a 10-40s wait is the model,
   * and it is the p90 tail people feel. "Looking that up…" was already better
   * than a bare spinner; naming the actual lookup is better again, and it costs
   * nothing because the reasoner already knows.
   */
  status?: string;
  /**
   * 16.A.4 — THE STREAM STOPPED BEFORE THE ANSWER DID.
   *
   * Text that arrived and was never confirmed by a `final` event. It is shown,
   * because throwing away words somebody has already read is its own kind of
   * confusing, but it is shown UNDER A LABEL SAYING IT IS INCOMPLETE and with
   * no rating controls. A partial answer that reads as a whole one is the
   * failure this flag exists to make impossible.
   */
  incomplete?: boolean;
}

/**
 * 16.A.4 — a tool name turned into something a person can read.
 *
 * The names come from `brainTools` in lib/brain/tools.ts and are the model's
 * vocabulary, not a colleague's. An unknown name falls back to its own text
 * with the underscores taken out rather than to a generic "working…", so a tool
 * added later says something true about itself on the day it lands instead of
 * silently disappearing behind a placeholder — the same reason
 * `summariseToolResult` prints "(no summariser for X)" out loud.
 */
const TOOL_LABELS: Record<string, string> = {
  search_clients: "Searching client records",
  find_client: "Looking up the client",
  client_360: "Reading the client's full record",
  website_360: "Reading the website record",
  knowledge_search: "Searching Verz's SOPs",
  expiring_services: "Checking domain, hosting and SSL renewals",
  expiring_maintenance: "Checking maintenance contracts",
  portfolio_summary: "Summarising the portfolio",
  live_site_check: "Checking the site live",
};
const toolLabel = (name: string) => TOOL_LABELS[name] ?? name.replace(/_/g, " ");

const SUGGESTIONS = [
  "When is SNM hosting expiring?",
  "What renewals expire in the next 30 days?",
  "Which clients have unused paid service credits?",
  "Tell me everything about Sree Narayana Mission before I call them.",
];

export function Chat({ email }: { email: string | null }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // A real question takes 8-40 seconds. A spinner with no number reads as
  // hung; a counter reads as working. Same reason MIRA reacts with an emoji
  // in Lark before it answers.
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 500);
    return () => clearInterval(t);
  }, [busy]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy]);

  /**
   * 16.A.4 — every update to the answer being streamed targets the LAST turn.
   *
   * Deliberately positional rather than tracking an index captured when the
   * turn was pushed. `busy` guarantees only one question is in flight, and the
   * only other writer of this state is `rate`, which targets a turn that
   * already has a conversation id — something a streaming turn does not get
   * until its `final` event. So "the last turn" is unambiguous for as long as
   * the stream is open, and it does not depend on a closure holding a length
   * that a concurrent render might have moved.
   */
  const patchLastTurn = (fn: (t: Turn) => Turn) =>
    setTurns((ts) => ts.map((t, i) => (i === ts.length - 1 ? fn(t) : t)));

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    // Both turns pushed at once: the question, and the empty answer that is
    // about to fill in. The placeholder is what turns a spinner sitting below
    // the conversation into an answer being written in place.
    setTurns((t) => [
      ...t,
      { role: "you", text: question },
      { role: "mira", text: "", streaming: true },
    ]);
    setInput("");
    setBusy(true);
    setElapsed(0);
    setError(null);

    const startedAt = Date.now();
    // What has arrived so far. Held here rather than read back out of React
    // state: a delta arrives every few milliseconds and each one needs the
    // total before it, which a state variable read inside an async loop cannot
    // reliably give.
    let preview = "";
    let sawFinal = false;
    try {
      const res = await fetch("/api/brain/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // "web" since 2026-08-23. It sent "web_ui" for a year, which the route
        // mapped with a ternary until 15.2.1 replaced that with strict
        // validation and did not check what this file actually sends.
        // `normaliseKind` still accepts the old spelling so a tab loaded
        // before this deploy keeps working.
        // 16.A.4: `stream` asks for server-sent events. Every gate still runs
        // before the first byte, so a refusal is still an ordinary non-200 with
        // a JSON body — handled immediately below, exactly as it was.
        body: JSON.stringify({ question, channel: "web", employeeEmail: email, stream: true }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}) as { error?: string });
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      if (!res.body) throw new Error("The browser did not give us a readable response.");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffered = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += decoder.decode(value, { stream: true });
        // SSE frames are separated by a blank line. Anything after the last one
        // is a partial frame and stays in the buffer until its terminator
        // arrives — splitting on single newlines instead is how a JSON payload
        // that happens to be delivered in two TCP segments becomes a parse
        // error halfway through an answer.
        let sep: number;
        while ((sep = buffered.indexOf("\n\n")) >= 0) {
          const frame = buffered.slice(0, sep);
          buffered = buffered.slice(sep + 2);
          let name = "message";
          let raw = "";
          for (const line of frame.split("\n")) {
            const clean = line.replace(/\r$/, "");
            if (clean.startsWith("event:")) name = clean.slice(6).trim();
            else if (clean.startsWith("data:")) raw += clean.slice(5).trim();
          }
          if (!raw) continue;
          let data: Record<string, unknown>;
          try {
            data = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (name === "delta") {
            preview += String(data.text ?? "");
            patchLastTurn((t) => ({ ...t, text: preview, status: undefined }));
          } else if (name === "reset") {
            // The model wrote a preamble and then decided to call a tool, so
            // what is on screen belongs to work that has not happened yet.
            preview = "";
            patchLastTurn((t) => ({ ...t, text: "" }));
          } else if (name === "status") {
            const tool = data.tool;
            if (typeof tool === "string") {
              patchLastTurn((t) => ({ ...t, status: toolLabel(tool) }));
            }
          } else if (name === "final") {
            sawFinal = true;
            // THE ANSWER IS TAKEN FROM `final`, NOT FROM WHAT WAS ASSEMBLED.
            // The deltas are a preview of a value the server already holds;
            // rendering the concatenation instead would make this component the
            // second place that decides what MIRA said, and the two would
            // disagree the first time a chunk went missing.
            patchLastTurn((t) => ({
              ...t,
              text: String(data.answer ?? preview),
              latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : Date.now() - startedAt,
              conversationId: (data.conversationId as string | null) ?? null,
              streaming: false,
              status: undefined,
            }));
          } else if (name === "error") {
            throw new Error(String(data.error ?? "The answer failed."));
          }
        }
      }

      if (!sawFinal) {
        // The connection ended without the event that confirms an answer. Never
        // treated as success: a truncated answer that reads as complete is the
        // worst outcome available here, and it is the same refusal the provider
        // adapter makes when a model stream stops without a finish reason.
        throw new Error(
          "The connection closed before MIRA finished answering. Anything shown above this line is incomplete."
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Leave nothing pretending to be an answer. An empty placeholder is
      // removed outright; one carrying half an answer is kept and LABELLED,
      // because words already read cannot be unread and hiding them would just
      // make the error mysterious.
      setTurns((ts) => {
        const last = ts[ts.length - 1];
        if (!last || last.role !== "mira" || !last.streaming) return ts;
        if (!last.text) return ts.slice(0, -1);
        return [...ts.slice(0, -1), { ...last, streaming: false, status: undefined, incomplete: true }];
      });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Rate an answer.
   *
   * Optimistic — the thumb fills in immediately and the request happens behind
   * it. A rating that fails to save is a lost data point; a UI that freezes
   * while it saves is a reason nobody rates anything, and a feedback mechanism
   * only works if using it is nearly free.
   */
  async function rate(index: number, rating: 1 | -1) {
    const turn = turns[index];
    if (!turn?.conversationId || turn.rating) return;
    setTurns((t) => t.map((x, i) => (i === index ? { ...x, rating } : x)));
    try {
      await fetch("/api/brain/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: turn.conversationId, rating }),
      });
    } catch {
      /* See above: the thumb stays, the data point is lost. */
    }
  }

  const thumb: React.CSSProperties = {
    border: "1px solid #eee",
    background: "#fff",
    borderRadius: 12,
    padding: "1px 8px",
    fontSize: 13,
    cursor: "pointer",
    lineHeight: 1.6,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{ flex: 1, overflowY: "auto", padding: "8px 0 16px" }}>
        {turns.length === 0 && (
          <div style={{ color: "#666", fontSize: 14, lineHeight: 1.7 }}>
            <p style={{ marginTop: 0 }}>
              Ask in plain language — no need to know where the information lives, or the
              client&apos;s exact registered name.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => ask(s)}
                  style={{
                    border: "1px solid #e0e0e0",
                    background: "#fafafa",
                    borderRadius: 14,
                    padding: "5px 12px",
                    fontSize: 13,
                    cursor: "pointer",
                    color: "#333",
                    textAlign: "left",
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((t, i) => (
          <div key={i} style={{ margin: "16px 0" }}>
            <div
              style={{
                fontSize: 11,
                color: t.role === "you" ? "#888" : "#0a7",
                fontWeight: 600,
                marginBottom: 4,
                letterSpacing: 0.3,
              }}
            >
              {t.role === "you" ? "YOU" : "MIRA"}
              {t.latencyMs != null && (
                <span style={{ color: "#bbb", fontWeight: 400 }}> · {(t.latencyMs / 1000).toFixed(1)}s</span>
              )}
              {/* 16.A.4. The counter moved INTO the turn that is being written,
                  so the seconds tick beside the words as they appear rather
                  than under a separate block that vanishes when the answer
                  lands. Same argument as the counter itself: a number reads as
                  working where a spinner reads as hung. */}
              {t.streaming && (
                <span style={{ color: "#bbb", fontWeight: 400 }}> · {elapsed}s</span>
              )}
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>
              {t.role === "mira" ? <Markdown text={t.text} /> : t.text}
            </div>
            {/* 16.A.4 — the wait, named. Shown only while nothing has been
                written yet: the moment the first token arrives, the answer
                itself is the better progress indicator. */}
            {t.streaming && !t.text && (
              <div style={{ fontSize: 13, color: "#888" }}>
                {t.status ? `${t.status}…` : "Looking that up…"}
              </div>
            )}
            {/* 16.A.4 — a stream that stopped. Said plainly, above the rating
                controls that this same flag withholds: half an answer must not
                be ratable, because a thumb on it would record a verdict about
                something MIRA never finished saying. */}
            {t.incomplete && (
              <div style={{ marginTop: 6, fontSize: 12, color: "#b00" }}>
                This answer stopped before it was finished. Ask again rather than relying on it.
              </div>
            )}
            {/* The only signal there is about whether real answers to real
                questions are any good. The eval suite measures nine fixed
                questions against a fixture client and says nothing about
                these. Shown quietly — it should cost nothing to use and
                nothing to ignore. */}
            {t.role === "mira" && t.conversationId && (
              <div style={{ marginTop: 6, display: "flex", gap: 6, alignItems: "center" }}>
                {t.rating ? (
                  <span style={{ fontSize: 12, color: "#999" }}>
                    {t.rating === 1 ? "Marked helpful — thanks." : "Marked unhelpful — Rupash will see it."}
                  </span>
                ) : (
                  <>
                    <button
                      onClick={() => rate(i, 1)}
                      title="This answered my question"
                      style={thumb}
                    >
                      👍
                    </button>
                    <button
                      onClick={() => rate(i, -1)}
                      title="This was wrong or unhelpful"
                      style={thumb}
                    >
                      👎
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}

        {/* 16.A.4: the standalone waiting block is gone. It said "MIRA /
            Looking that up… 12s" underneath the conversation and was replaced
            wholesale by the answer when it arrived — which is exactly the
            all-at-once behaviour this item exists to end. The same information
            now lives inside the answer's own turn, where it is progressively
            replaced by the words themselves. */}

        {error && (
          <div style={{ margin: "16px 0", fontSize: 13, color: "#b00", lineHeight: 1.6 }}>{error}</div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
        style={{ display: "flex", gap: 8, borderTop: "1px solid #eee", paddingTop: 14 }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
          placeholder="Ask MIRA anything about a client, a renewal or an SOP…"
          style={{
            flex: 1,
            padding: "9px 12px",
            fontSize: 14,
            border: "1px solid #ddd",
            borderRadius: 6,
            fontFamily: "inherit",
          }}
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          style={{
            padding: "9px 18px",
            fontSize: 14,
            borderRadius: 6,
            border: "none",
            background: busy || !input.trim() ? "#ddd" : "#111",
            color: "#fff",
            cursor: busy || !input.trim() ? "default" : "pointer",
          }}
        >
          Ask
        </button>
      </form>
    </div>
  );
}

