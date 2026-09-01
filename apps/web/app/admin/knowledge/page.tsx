import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { readListState, sortRows, listHref, ListSearch, Pager } from "@/lib/admin/list-controls";
import { supabaseService } from "@/lib/supabase";
import { KnowledgeTable } from "./knowledge-table";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";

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
export default async function KnowledgePage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>;
}) {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();
  const state = readListState(searchParams, { sort: "updated_at", dir: "desc" });

  const [{ data: documents }, { data: conversations }, { data: deleted }] = await Promise.all([
    supabase
      .from("knowledge_documents")
      // 2.7.5 — `department_key` and `shared_at` are what actually decide who
      // can read a document (0123's `department_row_visible`). They have
      // decided it since 16.B.10 and have never been on screen, so "why can
      // this person not see that SOP?" had no answer here.
      .select(
        "id, title, doc_type, source, source_url, content, tags, created_at, updated_at, source_synced_at, deleted_at, department_key, shared_at"
      )
      .is("deleted_at", null)
      .order("updated_at", { ascending: false }),
    // What people asked that knowledge could plausibly have answered. The
    // highest-value input to writing SOPs is what was actually asked and
    // missed, not what somebody imagines might be useful.
    supabase
      .from("ai_conversations")
      .select("question, created_at")
      .order("created_at", { ascending: false })
      .limit(50),
    // The trash. Small by nature and worth showing on the same screen: a
    // deleted document nobody can see is only half a soft delete.
    supabase
      .from("knowledge_documents")
      .select("id, title, doc_type, source, deleted_at")
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: false })
      .limit(50),
  ]);

  const stale = (documents ?? []).filter((d) => {
    const days = (Date.now() - new Date(d.updated_at).getTime()) / 86_400_000;
    return days > 365;
  }).length;

  const all = documents ?? [];
  const q = state.q.toLowerCase();
  // Content is searched, not just the title. "What do we say about Cloudflare"
  // should find the document that says it, not only one named after it — and
  // with the SOPs now ingested from Lark, the title is often a breadcrumb
  // fragment like "Handling Email Related Issues" while the useful words are
  // three paragraphs in.
  const filtered = q
    ? all.filter((d) =>
        [d.title, d.doc_type, d.source, (d.tags ?? []).join(" "), d.content]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
    : all;

  const sorted = sortRows(filtered, state, {
    title: (d) => d.title,
    doc_type: (d) => d.doc_type,
    source: (d) => d.source,
    size: (d) => (d.content ?? "").length,
    updated_at: (d) => d.updated_at,
    created_at: (d) => d.created_at,
  });
  const paged = sorted.slice((state.page - 1) * state.perPage, state.page * state.perPage);

  return (
    <>
      <PageHeader
        title="Knowledge"
        description="What MIRA answers “how do we handle X” from. Search is full-text with real relevance ranking, and the same function serves both MIRA and Dify — two callers ranking one corpus differently is how a question starts getting two answers depending which door it came in by."
      />

      {(documents ?? []).length <= 1 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-muted px-3 py-2.5 text-[13px] leading-relaxed">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
          <div>
            <strong>There is one document here, and it is a placeholder.</strong>
            <div className="mt-1 text-muted-foreground">
              Everything that reads from this is finished and tested: the ranking, the retrieval
              endpoint, MIRA&apos;s <code>knowledge_search</code> tool. They are all searching a
              corpus of one. This is the single largest gap in what the Brain can do, and closing it
              is writing, not engineering.
            </div>
          </div>
        </div>
      )}

      {stale > 0 && (
        <p className="text-[13px] text-warning-foreground">
          {stale} document{stale === 1 ? " has" : "s have"} not been touched in over a year. A stale
          SOP is a wrong answer waiting to be retrieved.
        </p>
      )}

      {/* Search, sort and paging — the corpus went from 1 document to 16 in a
          morning and will keep growing, and a list you have to scroll to audit
          is a list nobody audits. Content is searched as well as the title:
          "what do we say about Cloudflare" should find the document that says
          it, not only one titled after it. */}
      <ListSearch
        basePath="/admin/knowledge"
        state={state}
        placeholder="Search title, tags or content…"
        total={all.length}
        shown={filtered.length}
      />

      {/* This list is card-style rather than columnar — each row is a title, a
          summary and an excerpt, not a set of cells — so there are no column
          headings to click. A small sort control is the honest equivalent;
          faking a header row over a card layout would look like a table and
          behave like one only by accident. Sortable headings go where there
          are genuine columns. */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>Sort:</span>
        {[
          ["updated_at", "recently updated"],
          ["title", "title"],
          ["doc_type", "type"],
          ["source", "source"],
          ["size", "size"],
        ].map(([field, label]) => (
          <Link
            key={field}
            href={listHref("/admin/knowledge", state, {
              sort: field,
              dir: state.sort === field && state.dir === "asc" ? "desc" : "asc",
              page: 1,
            })}
            className={
              state.sort === field
                ? "rounded-md bg-muted px-1.5 py-0.5 text-foreground"
                : "rounded-md px-1.5 py-0.5 text-brand hover:bg-muted"
            }
          >
            {label}
            {state.sort === field ? (state.dir === "desc" ? " ↓" : " ↑") : ""}
          </Link>
        ))}
      </div>

      <KnowledgeTable
        documents={paged}
        recentQuestions={conversations ?? []}
        deleted={deleted ?? []}
      />

      <Pager basePath="/admin/knowledge" state={state} total={filtered.length} />
    </>
  );
}
