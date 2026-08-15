import { supabaseService } from "@/lib/supabase";
import { KnowledgeTable } from "./knowledge-table";

export const dynamic = "force-dynamic";

/**
 * Knowledge — the SOPs, FAQs and troubleshooting guides MIRA answers from.
 *
 * THIS IS THE LARGEST REMAINING GAP IN THE PRODUCT, and it is a content gap,
 * not a code one. The retrieval endpoint, the ranking (0022-0024) and the Dify
 * wiring are all finished and tested; they search **one** document. So "how do
 * we handle X" works mechanically and answers almost nothing.
 *
 * The screen exists to remove the last excuse for that. Adding an SOP was a
 * SQL INSERT, which meant it was never going to happen between other work.
 *
 * Deliberately plain: a title, a body, a type and some tags. No editor, no
 * attachments, no approval flow. The bottleneck is that nobody has written the
 * SOPs down, and a richer form does not help with that — it just gives the
 * writing more places to stall.
 */
export default async function KnowledgePage() {
  const supabase = supabaseService();

  const [{ data: documents }, { data: conversations }] = await Promise.all([
    supabase
      .from("knowledge_documents")
      .select("id, title, doc_type, source, source_url, content, tags, created_at, updated_at")
      .order("updated_at", { ascending: false }),
    // What people asked that knowledge could plausibly have answered. The
    // highest-value input to writing SOPs is what was actually asked and
    // missed, not what somebody imagines might be useful.
    supabase
      .from("ai_conversations")
      .select("question, created_at")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const stale = (documents ?? []).filter((d) => {
    const days = (Date.now() - new Date(d.updated_at).getTime()) / 86_400_000;
    return days > 365;
  }).length;

  return (
    <>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Knowledge</h1>
      <p style={{ color: "#666", marginTop: 0, fontSize: 14, maxWidth: 760, lineHeight: 1.6 }}>
        What MIRA answers &ldquo;how do we handle X&rdquo; from. Search is full-text with real
        relevance ranking, and the same function serves both MIRA and Dify — two callers ranking one
        corpus differently is how a question starts getting two answers depending which door it came
        in by.
      </p>

      {(documents ?? []).length <= 1 && (
        <div
          style={{
            border: "1px solid #e0a800",
            background: "#fff9e6",
            borderRadius: 6,
            padding: "14px 16px",
            margin: "18px 0",
            fontSize: 13,
            lineHeight: 1.6,
          }}
        >
          <strong>There is one document here, and it is a placeholder.</strong>
          <div style={{ marginTop: 6, color: "#5a4a00" }}>
            Everything that reads from this is finished and tested — the ranking, the retrieval
            endpoint, MIRA&apos;s <code>knowledge_search</code> tool. They are all searching a corpus
            of one. This is the single largest gap in what the Brain can do, and closing it is
            writing, not engineering.
          </div>
        </div>
      )}

      {stale > 0 && (
        <p style={{ color: "#c80", fontSize: 13 }}>
          {stale} document{stale === 1 ? " has" : "s have"} not been touched in over a year. A stale
          SOP is a wrong answer waiting to be retrieved.
        </p>
      )}

      <KnowledgeTable documents={documents ?? []} recentQuestions={conversations ?? []} />
    </>
  );
}
