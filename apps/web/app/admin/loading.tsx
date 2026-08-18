/**
 * The gap between clicking and seeing. Roadmap §2.11.4.6.
 *
 * Every screen here is server-rendered and several run half a dozen queries, so
 * a navigation could sit on the previous page for a noticeable moment with
 * nothing to say it had registered the click. A skeleton is not decoration
 * here: it is the difference between "slow" and "did that work?".
 *
 * Shaped like the pages it stands in for — a title bar, then a panel — so the
 * layout does not jump when the real thing arrives.
 */
export default function AdminLoading() {
  return (
    <div className="animate-pulse" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div className="mb-5 border-b pb-4">
        <div className="h-6 w-48 rounded bg-muted" />
        <div className="mt-2 h-3 w-96 max-w-full rounded bg-muted/70" />
      </div>
      <div className="rounded-lg border bg-card">
        <div className="border-b px-3 py-2">
          <div className="h-4 w-32 rounded bg-muted" />
        </div>
        <div className="flex flex-col gap-2 p-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-8 rounded bg-muted/60" />
          ))}
        </div>
      </div>
    </div>
  );
}
