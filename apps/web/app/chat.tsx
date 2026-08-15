"use client";

import { useEffect, useRef, useState } from "react";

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
}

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

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setTurns((t) => [...t, { role: "you", text: question }]);
    setInput("");
    setBusy(true);
    setElapsed(0);
    setError(null);

    const startedAt = Date.now();
    try {
      const res = await fetch("/api/brain/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, channel: "web_ui", employeeEmail: email }),
      });
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
      setTurns((t) => [
        ...t,
        {
          role: "mira",
          text: json.answer ?? "",
          latencyMs: json.latencyMs ?? Date.now() - startedAt,
          conversationId: json.conversationId ?? null,
        },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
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
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>
              {t.role === "mira" ? <Markdown text={t.text} /> : t.text}
            </div>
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

        {busy && (
          <div style={{ margin: "16px 0", fontSize: 13, color: "#888" }}>
            <div style={{ fontSize: 11, color: "#0a7", fontWeight: 600, marginBottom: 4 }}>MIRA</div>
            Looking that up… {elapsed}s
          </div>
        )}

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

/**
 * The small subset of markdown MIRA actually emits.
 *
 * The system prompt tells it to use **bold**, bullets and no tables, because
 * that is what renders in a Lark chat — so the web only has to handle the
 * same subset. Pulling in a markdown library to render four constructs would
 * be more dependency than the problem deserves, and the prompt is the thing
 * that keeps the two surfaces consistent.
 */
function Markdown({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => {
        const bullet = /^\s*[-•*]\s+/.test(line);
        const content = bullet ? line.replace(/^\s*[-•*]\s+/, "") : line;
        const parts = content.split(/(\*\*[^*]+\*\*)/g);
        const rendered = parts.map((p, j) =>
          p.startsWith("**") && p.endsWith("**") ? <strong key={j}>{p.slice(2, -2)}</strong> : p
        );
        if (!line.trim()) return <div key={i} style={{ height: 8 }} />;
        return (
          <div key={i} style={bullet ? { paddingLeft: 16, textIndent: -10 } : undefined}>
            {bullet ? "• " : ""}
            {rendered}
          </div>
        );
      })}
    </>
  );
}
