"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Doc {
  id: string;
  title: string;
  doc_type: string | null;
  source: string | null;
  source_url: string | null;
  content: string;
  tags: string[] | null;
  created_at: string;
  updated_at: string;
}

interface Hit {
  document_id: string;
  title: string;
  score: number;
  content: string;
}

const DOC_TYPES = ["sop", "faq", "troubleshooting", "policy", "technical"];

/**
 * Add, edit and — the part that earns its place — TEST.
 *
 * The test box runs the real `search_knowledge()` function, the same one MIRA's
 * `knowledge_search` tool and Dify's retrieval endpoint both call. Showing the
 * actual scores matters because they run low and lexical: 0.78, 0.62, 0.29 and
 * 0.07 are all correct hits on the same document. Anyone tuning a threshold
 * against an imagined 0-1 scale would throw away most of the right answers, and
 * that is exactly why Dify's score_threshold has to be 0.
 */
export function KnowledgeTable({
  documents,
  recentQuestions,
}: {
  documents: Doc[];
  recentQuestions: { question: string; created_at: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", docType: "sop", content: "", tags: "", sourceUrl: "" });
  const [testQuery, setTestQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function send(body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setError(null);
    try {
      const res = await fetch("/api/admin/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
      return json;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    if (!testQuery.trim()) return;
    const json = await send({ action: "test_search", query: testQuery.trim() }, "test");
    if (json) setHits(json.hits ?? []);
  }

  function startEdit(d: Doc) {
    setEditing(d.id);
    setDraft({
      title: d.title,
      docType: d.doc_type ?? "sop",
      content: d.content,
      tags: (d.tags ?? []).join(", "),
      sourceUrl: d.source_url ?? "",
    });
  }

  function startNew() {
    setEditing("new");
    setDraft({ title: "", docType: "sop", content: "", tags: "", sourceUrl: "" });
  }

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 36, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "#666", fontSize: 13, marginTop: 0, maxWidth: 760, lineHeight: 1.6 };
  const cell: React.CSSProperties = { padding: "10px 12px", borderTop: "1px solid #eee", fontSize: 13, verticalAlign: "top" };
  const input: React.CSSProperties = { fontSize: 13, padding: "6px 10px", border: "1px solid #ddd", borderRadius: 4 };

  return (
    <>
      {error && <div style={{ color: "#b00", fontSize: 13, margin: "12px 0" }}>{error}</div>}

      {/* ---- Editor ---- */}
      {editing ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await send(
              {
                action: editing === "new" ? "create" : "update",
                id: editing === "new" ? undefined : editing,
                title: draft.title,
                docType: draft.docType,
                content: draft.content,
                tags: draft.tags,
                sourceUrl: draft.sourceUrl,
              },
              "save"
            );
            if (ok) setEditing(null);
          }}
          style={{ marginTop: 20, padding: 18, border: "1px solid #ddd", borderRadius: 8, background: "#fafafa", maxWidth: 900 }}
        >
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <input required value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title — how someone would ask for this" style={{ ...input, flex: 1, minWidth: 280 }} />
            <select value={draft.docType} onChange={(e) => setDraft({ ...draft, docType: e.target.value })} style={{ ...input, padding: "6px" }}>
              {DOC_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <textarea
            required
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
            rows={12}
            placeholder="The actual procedure. Write it the way you would explain it to a new hire — numbered steps, the trap to avoid, when to escalate."
            style={{ ...input, width: "100%", fontFamily: "inherit", lineHeight: 1.6, boxSizing: "border-box" }}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            <input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder="tags, comma separated" style={{ ...input, width: 240 }} />
            <input value={draft.sourceUrl} onChange={(e) => setDraft({ ...draft, sourceUrl: e.target.value })} placeholder="source URL (optional)" style={{ ...input, width: 240 }} />
            <button type="submit" disabled={busy === "save"} style={{ fontSize: 13, padding: "6px 18px", borderRadius: 4, border: "none", background: "#111", color: "#fff", cursor: "pointer" }}>
              {busy === "save" ? "Saving…" : editing === "new" ? "Add" : "Save"}
            </button>
            <button type="button" onClick={() => setEditing(null)} style={{ border: "none", background: "none", color: "#888", cursor: "pointer", fontSize: 13 }}>Cancel</button>
          </div>
        </form>
      ) : (
        <button onClick={startNew} style={{ marginTop: 20, border: "none", background: "#111", color: "#fff", borderRadius: 6, padding: "8px 18px", fontSize: 13, cursor: "pointer" }}>
          + Add a document
        </button>
      )}

      {/* ---- Documents ---- */}
      <h2 style={h2}>Documents ({documents.length})</h2>
      <table style={{ borderCollapse: "collapse", marginTop: 12, width: "100%", maxWidth: 980 }}>
        <tbody>
          {documents.map((d) => (
            <tr key={d.id}>
              <td style={{ ...cell, paddingLeft: 0 }}>
                <strong>{d.title}</strong>
                <div style={{ color: "#888", fontSize: 11, marginTop: 2 }}>
                  {d.doc_type} · {d.source ?? "manual"} · updated {d.updated_at.slice(0, 10)}
                  {(d.tags ?? []).length > 0 && ` · ${(d.tags ?? []).join(", ")}`}
                </div>
                <div style={{ color: "#666", fontSize: 12, marginTop: 6, lineHeight: 1.6, maxWidth: 640 }}>
                  {expanded === d.id ? d.content : `${d.content.slice(0, 180)}${d.content.length > 180 ? "…" : ""}`}
                </div>
                {d.content.length > 180 && (
                  <button onClick={() => setExpanded(expanded === d.id ? null : d.id)} style={{ border: "none", background: "none", color: "#06c", cursor: "pointer", fontSize: 11, padding: "4px 0" }}>
                    {expanded === d.id ? "less" : "more"}
                  </button>
                )}
              </td>
              <td style={{ ...cell, whiteSpace: "nowrap" }}>
                <button onClick={() => startEdit(d)} style={{ border: "1px solid #ddd", background: "#fff", borderRadius: 4, padding: "3px 12px", fontSize: 12, cursor: "pointer" }}>Edit</button>
                <div style={{ marginTop: 6 }}>
                  <button
                    disabled={busy === d.id}
                    onClick={() => {
                      if (confirm(`Delete "${d.title}"? MIRA will stop being able to answer from it.`)) {
                        send({ action: "delete", id: d.id }, d.id);
                      }
                    }}
                    style={{ border: "none", background: "none", color: "#b00", cursor: "pointer", fontSize: 12 }}
                  >
                    delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ---- Test search ---- */}
      <h2 style={h2}>Test a search</h2>
      <p style={sub}>
        Runs the real ranking function — the same one MIRA and Dify both call. Scores are lexical and
        run low: 0.78, 0.62, 0.29 and 0.07 can all be correct hits on the same document. That is why
        Dify&apos;s <code>score_threshold</code> must be <strong>0</strong>; its default of 0.5 would
        discard half of them.
      </p>
      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
        <input
          value={testQuery}
          onChange={(e) => setTestQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runTest()}
          placeholder="e.g. how do we handle stale content"
          style={{ ...input, width: 340 }}
        />
        <button onClick={runTest} disabled={busy === "test"} style={{ fontSize: 13, padding: "6px 16px", borderRadius: 4, border: "1px solid #ddd", background: "#fff", cursor: "pointer" }}>
          {busy === "test" ? "Searching…" : "Search"}
        </button>
      </div>
      {hits && (
        <div style={{ marginTop: 12, maxWidth: 900 }}>
          {hits.length === 0 ? (
            <p style={{ color: "#c80", fontSize: 13 }}>
              No match. That is what MIRA would say to this question too — worth writing the document
              that answers it.
            </p>
          ) : (
            hits.map((h) => (
              <div key={h.document_id} style={{ borderTop: "1px solid #eee", padding: "10px 0", fontSize: 13 }}>
                <strong>{h.title}</strong>
                <span style={{ marginLeft: 8, color: h.score > 0.5 ? "#0a7" : "#c80", fontSize: 12 }}>
                  score {h.score.toFixed(3)}
                </span>
                <div style={{ color: "#666", fontSize: 12, marginTop: 4, lineHeight: 1.6 }}>
                  {h.content.slice(0, 200)}…
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ---- What people actually asked ---- */}
      <h2 style={h2}>What people have asked</h2>
      <p style={sub}>
        The best guide to what to write next. A question that got a thin answer is a document that
        does not exist yet — and that is far more useful than guessing at what might be needed.
      </p>
      <ul style={{ marginTop: 12, fontSize: 13, color: "#555", lineHeight: 1.9, maxWidth: 760 }}>
        {recentQuestions.slice(0, 12).map((q, i) => (
          <li key={i}>
            {q.question}
            <span style={{ color: "#bbb", fontSize: 11 }}> · {q.created_at.slice(0, 10)}</span>
          </li>
        ))}
        {!recentQuestions.length && <li style={{ color: "#999" }}>Nothing asked yet.</li>}
      </ul>
    </>
  );
}
