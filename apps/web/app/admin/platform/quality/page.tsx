import Link from "next/link";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * Answer quality — the screen for the question nothing else in the console
 * answers: is MIRA any good?
 *
 * Everything else measures the machine. Latency, tokens, cost, which model,
 * which tools, how many rows each returned. All of it can look perfect while
 * every answer is wrong.
 *
 * Two independent signals here, and the second matters more than it looks:
 *
 *   RATINGS (migration 0051) are what people actually thought. Honest, and
 *   sparse — people do not rate things. Unrated is shown as its own number
 *   rather than folded into "fine", because treating silence as approval is
 *   the easiest way to make a feedback system lie.
 *
 *   DEAD ENDS (migration 0049) need nobody to press anything. A question where
 *   `search_clients` came back with NOTHING is a question MIRA could not ground
 *   in a real client, and that is a failure whether or not the asker bothered
 *   to say so. This is the signal that works from day one, while ratings are
 *   still a trickle.
 */
export default async function QualityPage() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const [{ data: rated }, { count: totalAnswers }, { data: emptySearches }, { data: toolRows }] =
    await Promise.all([
      supabase
        .from("ai_conversations")
        .select("id, created_at, question, answer, model_used, rating, rating_note, requested_by_employee_id, channel")
        .not("rating", "is", null)
        .gte("created_at", since)
        .order("rated_at", { ascending: false })
        .limit(50),
      supabase
        .from("ai_conversations")
        .select("id", { count: "exact", head: true })
        .gte("created_at", since),
      // The dead ends: a search that found nothing. Ordered newest first and
      // capped — this is a working list, not an archive.
      supabase
        .from("tool_calls")
        .select("conversation_id, tool_name, arguments, created_at")
        .eq("tool_name", "search_clients")
        .eq("result_rows", 0)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(40),
      supabase
        .from("tool_calls")
        .select("tool_name, ok, result_rows, duration_ms")
        .gte("created_at", since)
        .limit(1000),
    ]);

  // Names for the people who rated, in one query rather than per row.
  const raterIds = [...new Set((rated ?? []).map((r) => r.requested_by_employee_id).filter(Boolean))];
  const { data: people } = raterIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", raterIds)
    : { data: [] };
  const nameById = Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name]));

  // The questions behind the dead ends. Traces deliberately carry no foreign
  // key to ai_conversations (see 0049), so this is a lookup, not a join — and
  // a dead end with no conversation row is an answer that also FAILED, which
  // is worth seeing rather than dropping.
  const deadEndIds = [...new Set((emptySearches ?? []).map((e) => e.conversation_id))];
  const { data: deadEndConversations } = deadEndIds.length
    ? await supabase
        .from("ai_conversations")
        .select("id, created_at, question, answer, rating")
        .in("id", deadEndIds.slice(0, 40))
    : { data: [] };
  const conversationById = Object.fromEntries((deadEndConversations ?? []).map((c) => [c.id, c]));

  const helpful = (rated ?? []).filter((r) => r.rating === 1).length;
  const unhelpful = (rated ?? []).filter((r) => r.rating === -1).length;
  const total = totalAnswers ?? 0;

  // Tool health, the same aggregate as scripts/trace-report.mjs. Here because
  // Rupash is not going to run a CLI, and this is the number that turns "MIRA
  // is sometimes wrong" into something with a fix attached.
  const byTool = new Map<string, { calls: number; errors: number; empty: number; ms: number[] }>();
  for (const r of toolRows ?? []) {
    let t = byTool.get(r.tool_name);
    if (!t) byTool.set(r.tool_name, (t = { calls: 0, errors: 0, empty: 0, ms: [] }));
    t.calls++;
    if (!r.ok) t.errors++;
    else if (r.result_rows === 0) t.empty++;
    t.ms.push(r.duration_ms ?? 0);
  }

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 40, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "#666", fontSize: 13, marginTop: 0, maxWidth: 760, lineHeight: 1.6 };
  const cell: React.CSSProperties = { padding: "8px 12px", borderTop: "1px solid #eee", fontSize: 13, verticalAlign: "top" };

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Answer quality</h1>
      <p style={sub}>
        Last 30 days. Everything else in this console measures the machine — latency, tokens, cost,
        which model. All of that can look perfect while the answers are wrong. This page is the two
        signals that say whether MIRA is actually useful.
      </p>

      {/* ---- Ratings ---- */}
      <h2 style={h2}>What people said</h2>
      <p style={sub}>
        A rating comes from the person who asked — 👍/👎 in the web chat, or a bare
        &ldquo;wrong&rdquo;/&ldquo;thanks&rdquo; reply in Lark.{" "}
        <strong>Unrated is not neutral.</strong> Most answers are never rated, so the figure that
        matters is how many were rated at all, not the ratio between them.
      </p>
      <p style={{ fontSize: 14, marginTop: 12 }}>
        <strong>{helpful + unhelpful}</strong> of <strong>{total}</strong> answers rated
        {total > 0 && (
          <span style={{ color: "#888" }}> ({(((helpful + unhelpful) / total) * 100).toFixed(0)}%)</span>
        )}{" "}
        · <span style={{ color: "#0a7" }}>{helpful} helpful</span> ·{" "}
        <span style={{ color: "#b00" }}>{unhelpful} unhelpful</span>
      </p>

      {rated && rated.length > 0 ? (
        <table style={{ borderCollapse: "collapse", marginTop: 12, maxWidth: 1000 }}>
          <tbody>
            {rated.map((r) => (
              <tr key={r.id}>
                <td style={{ ...cell, paddingLeft: 0, whiteSpace: "nowrap", color: "#888" }}>
                  {r.created_at.slice(0, 16).replace("T", " ")}
                </td>
                <td style={{ ...cell, whiteSpace: "nowrap" }}>
                  <span style={{ color: r.rating === 1 ? "#0a7" : "#b00", fontWeight: 600 }}>
                    {r.rating === 1 ? "helpful" : "UNHELPFUL"}
                  </span>
                </td>
                <td style={{ ...cell, color: "#666", whiteSpace: "nowrap" }}>
                  {nameById[r.requested_by_employee_id ?? ""] ?? "—"}
                </td>
                <td style={cell}>
                  <div style={{ color: "#111" }}>{r.question}</div>
                  {r.rating_note && (
                    <div style={{ color: "#b00", marginTop: 4 }}>&ldquo;{r.rating_note}&rdquo;</div>
                  )}
                  {r.rating === -1 && (
                    <div style={{ color: "#888", marginTop: 4, fontSize: 12 }}>
                      {(r.answer ?? "").replace(/\s+/g, " ").slice(0, 220)}…
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p style={{ ...sub, marginTop: 12 }}>
          Nothing rated yet. The thumbs are in the web chat and a bare &ldquo;wrong&rdquo; works in Lark;
          until people use them, the section below is the only quality signal there is — and it is the
          one that needs nobody to do anything.
        </p>
      )}

      {/* ---- Dead ends ---- */}
      <h2 style={h2}>Questions MIRA could not ground</h2>
      <p style={sub}>
        Every one of these is a question where <code>search_clients</code> came back with{" "}
        <strong>nothing</strong>. That is a failure whether or not anyone said so, and it has exactly
        two causes worth separating: the client is genuinely not in the Brain, or the search is too
        narrow to find one that is. Read the question and it is usually obvious which.
      </p>
      {emptySearches && emptySearches.length > 0 ? (
        <table style={{ borderCollapse: "collapse", marginTop: 12, maxWidth: 1000 }}>
          <tbody>
            {emptySearches.map((e, i) => {
              const c = conversationById[e.conversation_id];
              const query = (e.arguments as { query?: string } | null)?.query ?? "";
              return (
                <tr key={`${e.conversation_id}-${i}`}>
                  <td style={{ ...cell, paddingLeft: 0, whiteSpace: "nowrap", color: "#888" }}>
                    {e.created_at.slice(0, 16).replace("T", " ")}
                  </td>
                  <td style={{ ...cell, fontFamily: "ui-monospace, monospace", color: "#b00" }}>
                    {query}
                  </td>
                  <td style={cell}>
                    {c ? (
                      <>
                        <div style={{ color: "#111" }}>{c.question}</div>
                        {c.rating === -1 && (
                          <div style={{ color: "#b00", fontSize: 12, marginTop: 3 }}>rated unhelpful</div>
                        )}
                      </>
                    ) : (
                      // 0049 keeps traces without a conversation row on purpose:
                      // the answer died before it could be logged.
                      <span style={{ color: "#b00" }}>
                        the answer failed before it could be logged — the trace is all there is
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p style={{ ...sub, marginTop: 12 }}>
          No dead ends in the last 30 days. Every search found something.
        </p>
      )}

      {/* ---- Tool health ---- */}
      <h2 style={h2}>Tool health</h2>
      <p style={sub}>
        How each tool behaved, from the traces. A tool that <em>errors</em> and a tool that returns{" "}
        <em>nothing</em> look identical from the answer and are completely different problems: one is
        a bug, the other is a search that needs loosening or a corpus that needs filling.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12 }}>
        <thead>
          <tr style={{ fontSize: 11, color: "#888", textAlign: "left" }}>
            <th style={{ padding: "0 12px 6px 0" }}>tool</th>
            <th style={{ padding: "0 12px 6px" }}>calls</th>
            <th style={{ padding: "0 12px 6px" }}>errors</th>
            <th style={{ padding: "0 12px 6px" }}>came back empty</th>
            <th style={{ padding: "0 12px 6px" }}>median</th>
          </tr>
        </thead>
        <tbody>
          {[...byTool.entries()]
            .sort((a, b) => b[1].calls - a[1].calls)
            .map(([name, t]) => {
              const ms = t.ms.sort((a, b) => a - b);
              const median = ms.length ? ms[Math.floor(ms.length / 2)] : 0;
              return (
                <tr key={name}>
                  <td style={{ ...cell, paddingLeft: 0, fontFamily: "ui-monospace, monospace" }}>{name}</td>
                  <td style={cell}>{t.calls}</td>
                  <td style={{ ...cell, color: t.errors ? "#b00" : "#888" }}>
                    {t.errors} {t.calls ? `(${((t.errors / t.calls) * 100).toFixed(0)}%)` : ""}
                  </td>
                  <td style={{ ...cell, color: t.empty ? "#c60" : "#888" }}>
                    {t.empty} {t.calls ? `(${((t.empty / t.calls) * 100).toFixed(0)}%)` : ""}
                  </td>
                  <td style={{ ...cell, color: "#888" }}>{median}ms</td>
                </tr>
              );
            })}
          {byTool.size === 0 && (
            <tr>
              <td style={{ ...cell, paddingLeft: 0, color: "#888" }} colSpan={5}>
                No tool calls recorded yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <p style={{ marginTop: 36, fontSize: 12, color: "#888" }}>
        Traces are summaries, never payloads — see migration 0049 for why.{" "}
        <Link href="/admin/platform">Back to Platform</Link>
      </p>
    </>
  );
}
