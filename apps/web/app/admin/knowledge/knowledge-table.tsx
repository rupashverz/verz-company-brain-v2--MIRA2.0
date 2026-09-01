"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { AlertTriangle, Plus, Search, RotateCcw } from "lucide-react";
import { cn, whenDate } from "@/lib/ui";
import { SavedViews } from "@/components/admin/saved-views";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel } from "@/components/ui/panel";
import { Input, Select } from "@/components/ui/table";

interface Doc {
  id: string;
  title: string;
  doc_type: string | null;
  source: string | null;
  source_url: string | null;
  content: string;
  tags: string[] | null;
  /** 2.7.5. NULL is not "everyone" — see 0123's own column comment. */
  department_key?: string | null;
  /** When it was published company-wide. NULL means owned and unpublished. */
  shared_at?: string | null;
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
 *
 * THE SCORE IS NOT COLOURED BY A THRESHOLD ANY MORE. It used to go green above
 * 0.5 and amber below, which is the precise misreading the paragraph beside it
 * warns against: it taught the eye that 0.29 is a poor hit when the whole point
 * is that 0.29 is a good one. Scores are now plain, in tabular figures so they
 * line up down the list, and the ranking does the ranking.
 */
export function KnowledgeTable({
  documents,
  recentQuestions,
  deleted,
}: {
  documents: Doc[];
  recentQuestions: { question: string; created_at: string }[];
  deleted: { id: string; title: string; doc_type: string | null; source: string | null; deleted_at: string }[];
}) {
  const router = useRouter();
  const toast = useToast();
  const confirmAction = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", docType: "sop", content: "", tags: "", sourceUrl: "" });
  const [testQuery, setTestQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  async function send(body: Record<string, unknown>, tag: string, done?: string) {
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
      if (done) toast.success(done);
      return json;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      toast.error(message);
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

  return (
    <>
      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-muted px-3 py-2 text-[13px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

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
              "save",
              editing === "new" ? `"${draft.title}" added` : `"${draft.title}" saved`
            );
            if (ok) setEditing(null);
          }}
          className="mt-5 max-w-4xl rounded-lg border bg-card p-4"
        >
          <div className="flex flex-wrap gap-2">
            <Input
              required
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="Title — how someone would ask for this"
              aria-label="Document title"
              className="min-w-[280px] flex-1"
            />
            <Select
              value={draft.docType}
              onChange={(e) => setDraft({ ...draft, docType: e.target.value })}
              aria-label="Document type"
            >
              {DOC_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          </div>
          <textarea
            required
            value={draft.content}
            onChange={(e) => setDraft({ ...draft, content: e.target.value })}
            rows={12}
            placeholder="The actual procedure. Write it the way you would explain it to a new hire — numbered steps, the trap to avoid, when to escalate."
            aria-label="Document content"
            className="mt-2 w-full rounded-md border border-input bg-card p-2.5 text-[13px] leading-relaxed placeholder:text-muted-foreground/70"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input
              value={draft.tags}
              onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
              placeholder="tags, comma separated"
              aria-label="Tags"
              className="w-60"
            />
            <Input
              value={draft.sourceUrl}
              onChange={(e) => setDraft({ ...draft, sourceUrl: e.target.value })}
              placeholder="source URL (optional)"
              aria-label="Source URL"
              className="w-60"
            />
            <Button size="sm" type="submit" disabled={busy === "save"}>
              {busy === "save" ? "Saving…" : editing === "new" ? "Add" : "Save"}
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button size="sm" className="mt-5" onClick={startNew}>
          <Plus className="size-4" /> Add a document
        </Button>
      )}

      {/* ---- Documents ---- */}
      <Panel className="mt-4" title="Documents" count={documents.length} actions={<SavedViews screen="knowledge" />} bodyClassName="divide-y">
        {!documents.length && (
          <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches that.</p>
        )}
        {documents.map((d) => (
          <div key={d.id} className="p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium">{d.title}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Badge dot={false}>{d.doc_type}</Badge>
                  <span>{d.source ?? "manual"}</span>
                  <span>· updated {whenDate(d.updated_at)}</span>
                  {(d.tags ?? []).length > 0 && <span>· {(d.tags ?? []).join(", ")}</span>}
                </div>
                {/* ── 2.7.5 — WHO CAN READ THIS ────────────────────────────
                    The item asks "which assistants may read which documents",
                    and the honest answer is that assistants do not have
                    document permissions — PEOPLE do, and the agent answers as
                    the person who asked. A second, per-assistant ACL would be
                    a third authority on the same question, and this repository
                    already knows what two authorities cost.

                    So this renders the model that really decides it (0123):
                    ownership by department, plus publication. Published is the
                    common case and says so quietly; owned-and-unpublished is
                    the one somebody needs to find, so it is the loud one. */}
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {d.shared_at ? (
                    <>
                      Readable by everyone
                      {d.department_key ? <> · owned by {d.department_key}</> : null} · published{" "}
                      {whenDate(d.shared_at)}
                    </>
                  ) : d.department_key ? (
                    <span className="text-warning-foreground">
                      Readable only by {d.department_key} — owned and not published
                    </span>
                  ) : (
                    <span className="text-warning-foreground">
                      No owning department and not published, so only someone whose department is
                      also unset can reach it — 0123 is explicit that a null owner is not
                      &ldquo;everyone&rdquo;
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => startEdit(d)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy === d.id}
                  className="text-danger hover:bg-danger-muted"
                  onClick={async () => {
                    // The wording tracks the BEHAVIOUR. Before 0062 this
                    // said "there is no version history, so this is the only
                    // copy", which was true of a hard DELETE and is now a
                    // lie — and a safeguard that overstates the danger gets
                    // clicked through exactly like one that understates it.
                    // The typed confirmation went with it: that cost is
                    // reserved for the irreversible, and this is restorable
                    // from the trash below.
                    const result = await confirmAction({
                      title: `Delete "${d.title}"?`,
                      destructive: true,
                      confirmLabel: "Delete document",
                      consequences: [
                        "MIRA stops being able to answer from it, on every channel, immediately.",
                        "It moves to the trash on this page and can be restored from there.",
                        d.source === "lark"
                          ? "It came from the Lark wiki, so the next wiki sync will bring it back anyway."
                          : "It was written here, so restoring it from the trash is the only way back.",
                      ],
                    });
                    if (result) {
                      send({ action: "delete", id: d.id }, d.id, `"${d.title}" deleted`);
                    }
                  }}
                >
                  Delete
                </Button>
              </div>
            </div>
            <p className="mt-2 max-w-3xl whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {expanded === d.id ? d.content : `${d.content.slice(0, 180)}${d.content.length > 180 ? "…" : ""}`}
            </p>
            {d.content.length > 180 && (
              <button
                type="button"
                onClick={() => setExpanded(expanded === d.id ? null : d.id)}
                className="mt-1 text-[11px] text-brand hover:underline"
              >
                {expanded === d.id ? "less" : "more"}
              </button>
            )}
          </div>
        ))}
      </Panel>

      {/* ---- Test search ---- */}
      <Panel
        className="mt-4"
        bodyClassName="p-3"
        title="Test a search"
        description="Runs the real ranking function, the same one MIRA and Dify both call. Scores are lexical and run low: 0.78, 0.62, 0.29 and 0.07 can all be correct hits on the same document."
      >
      <p className="mb-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        Scores are lexical and run low, which is why Dify&apos;s <code>score_threshold</code> must be{" "}
        <strong className="text-foreground">0</strong>: its default of 0.5 would discard half of the
        correct hits.
      </p>
      <div className="flex flex-wrap gap-2">
        <Input
          value={testQuery}
          onChange={(e) => setTestQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runTest()}
          placeholder="e.g. how do we handle stale content"
          aria-label="Test search query"
          className="w-80"
        />
        <Button size="sm" variant="outline" onClick={runTest} disabled={busy === "test"}>
          <Search className="size-4" />
          {busy === "test" ? "Searching…" : "Search"}
        </Button>
      </div>
      {hits && (
        <div className="mt-3 max-w-4xl">
          {hits.length === 0 ? (
            <p className="rounded-lg border border-warning/40 bg-warning-muted px-3 py-2 text-[13px]">
              No match. That is what MIRA would say to this question too — worth writing the document
              that answers it.
            </p>
          ) : (
            <div className="flex flex-col divide-y rounded-lg border bg-card">
              {hits.map((h) => (
                <div key={h.document_id} className="p-3 text-[13px]">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium">{h.title}</span>
                    <span className="text-xs text-muted-foreground tabular">
                      score {h.score.toFixed(3)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {h.content.slice(0, 200)}…
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      </Panel>

      {/* ---- Trash ---- */}
      {deleted.length > 0 && (
        <Panel
          className="mt-4"
          title="Deleted"
          count={deleted.length}
          description="Soft-deleted since 0062: excluded from search so MIRA cannot answer from them, and restorable. A hard delete took the text with the row, on the one table written entirely by hand."
          bodyClassName="divide-y"
        >
          {deleted.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2 p-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium">{d.title}</div>
                <div className="text-[11px] text-muted-foreground">
                  {d.doc_type} · {d.source ?? "manual"} · deleted {whenDate(d.deleted_at)}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy === d.id}
                onClick={() => send({ action: "restore", id: d.id }, d.id, `"${d.title}" restored`)}
              >
                <RotateCcw className="size-3.5" /> Restore
              </Button>
            </div>
          ))}
        </Panel>
      )}

      {/* ---- What people actually asked ---- */}
      <Panel
        className="mt-4"
        bodyClassName="p-3"
        title="What people have asked"
        description="The best guide to what to write next. A question that got a thin answer is a document that does not exist yet, and that is far more useful than guessing at what might be needed."
      >
      <ul className="flex max-w-3xl flex-col gap-1.5 text-[13px]">
        {recentQuestions.slice(0, 12).map((q, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-2">
            <span>{q.question}</span>
            <span className="text-[11px] text-muted-foreground/70">{whenDate(q.created_at)}</span>
          </li>
        ))}
        {!recentQuestions.length && <li className="text-muted-foreground">Nothing asked yet.</li>}
      </ul>
      </Panel>
    </>
  );
}

/** Kept for the sort links on the page, which are plain anchors. */
export const knowledgeSortLinkClass = (active: boolean) =>
  cn("rounded-md px-1.5 py-0.5 hover:bg-muted", active ? "text-foreground" : "text-brand");
