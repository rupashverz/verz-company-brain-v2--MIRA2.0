"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useRouter } from "next/navigation";
import { Search, Building2, User, BookOpen, CornerDownLeft, ArrowRight } from "lucide-react";
import { cn } from "@/lib/ui";

/**
 * ⌘K: go anywhere by typing.
 *
 * WHY THIS IS THE ONE "OPTIONAL" ITEM WORTH BUILDING. The console holds 3,543
 * clients, 126 people and 16 documents behind three separate list screens, each
 * with its own search box. Reaching a client you can name is: open the sidebar
 * group, open Clients, type, wait for the page, click. That is four steps of
 * navigation to do the thing this console is most often opened to do, and it
 * is the reason a person asks MIRA instead of looking.
 *
 * DESTINATIONS ARE SEARCHED TOO, not just records. Half of what anybody wants
 * from a console is a SCREEN — "settings", "audit", "refusals" — and a palette
 * that only finds rows makes you learn where every page lives anyway. Screens
 * are matched locally, so they appear instantly with no request at all.
 *
 * THE REQUEST IS DEBOUNCED AND THE LAST ONE WINS. Typing "carecorner" fires
 * ten searches, they return out of order, and without a sequence check the
 * results for "care" can land after the results for "carecorner" and sit there
 * looking authoritative. `seq` is compared on arrival and a stale response is
 * dropped rather than rendered.
 *
 * A FAILED SEARCH SAYS SO. "Found nothing" and "could not look" are different
 * answers and this repo has paid four times for code that showed them the same
 * way — an empty dropdown after a 500 is indistinguishable from a client who
 * genuinely is not there.
 */

interface Hit {
  kind: "client" | "person" | "document";
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
}

interface Destination {
  href: string;
  label: string;
  group: string;
}

/**
 * Every screen, flat. Kept beside the nav rather than derived from it: the nav
 * is a tree built for browsing, this is a list built for typing, and the two
 * want different labels — "Connections & syncs" is right in a sidebar and
 * "syncs" is what somebody types.
 *
 * ── 16.F.53 — SEPARATE LABELS, NOT SEPARATE COVERAGE ───────────────────────
 *
 * That reasoning is about wording and it was being read as licence for a
 * different SET. Seven screens had drifted out of this list while sitting in
 * the sidebar — Websites, Renewals, Ticket synthesis, Signals, Architecture,
 * Roadmap, and Teaching, which is the one that prompted the check. A screen
 * you cannot type the name of is half-reachable, and nothing said so.
 *
 * `evals/admin-authorization.mjs` now asserts that every sidebar destination
 * appears here. It compares HREFS and never labels, so the paragraph above
 * still holds: type "syncs", read "Connections & syncs".
 */
const DESTINATIONS: Destination[] = [
  { href: "/admin", label: "Overview", group: "Go to" },
  { href: "/admin/clients", label: "Clients", group: "Go to" },
  { href: "/admin/websites", label: "Websites", group: "Go to" },
  { href: "/admin/renewals", label: "Renewals", group: "Go to" },
  { href: "/admin/assistants", label: "Assistants", group: "Go to" },
  { href: "/admin/people", label: "People", group: "Go to" },
  { href: "/admin/roles", label: "Roles", group: "Go to" },
  { href: "/admin/knowledge", label: "Knowledge", group: "Go to" },
  { href: "/admin/synthesis", label: "Ticket synthesis", group: "Go to" },
  { href: "/admin/teaching", label: "Teaching", group: "Go to" },
  { href: "/admin/models", label: "Models", group: "Go to" },
  { href: "/admin/platform", label: "Connections & syncs", group: "Go to" },
  { href: "/admin/platform/site-health", label: "Site health", group: "Go to" },
  { href: "/admin/platform/backups", label: "Backups & export", group: "Go to" },
  { href: "/admin/platform/settings", label: "Settings", group: "Go to" },
  { href: "/admin/platform/templates", label: "Messages", group: "Go to" },
  { href: "/admin/security", label: "Security", group: "Go to" },
  { href: "/admin/activity/questions", label: "Questions", group: "Go to" },
  { href: "/admin/signals", label: "Signals", group: "Go to" },
  { href: "/admin/platform/quality", label: "Answer quality", group: "Go to" },
  { href: "/admin/activity/refusals", label: "Refusals", group: "Go to" },
  { href: "/admin/platform/audit", label: "Audit log", group: "Go to" },
  { href: "/admin/architecture", label: "Architecture", group: "Go to" },
  { href: "/admin/roadmap", label: "Roadmap", group: "Go to" },
];

const ICON = {
  client: Building2,
  person: User,
  document: BookOpen,
} as const;

const GROUP_LABEL = {
  client: "Clients",
  person: "People",
  document: "Knowledge",
} as const;

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [hits, setHits] = React.useState<Hit[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const seq = React.useRef(0);

  // ⌘K on a Mac, Ctrl+K elsewhere. Also "/" when nothing else has focus, which
  // costs nothing and is what people who never learn a shortcut still try.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typingElsewhere =
        e.target instanceof HTMLElement &&
        (e.target.tagName === "INPUT" ||
          e.target.tagName === "TEXTAREA" ||
          e.target.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.key === "/" && !typingElsewhere && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const destinations = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return DESTINATIONS.slice(0, 6);
    return DESTINATIONS.filter((d) => d.label.toLowerCase().includes(q)).slice(0, 6);
  }, [query]);

  React.useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/search?q=${encodeURIComponent(q)}`);
        const json = await res.json();
        // Out-of-order guard: only the newest request may paint.
        if (mine !== seq.current) return;
        if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
        setHits(json.hits ?? []);
        setError(null);
      } catch (e) {
        if (mine !== seq.current) return;
        setHits([]);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  // One flat list of everything selectable, because the arrow keys move
  // through what is on screen rather than through a data model.
  const rows = React.useMemo(
    () => [
      ...destinations.map((d) => ({ href: d.href, title: d.label, group: "Go to", kind: "nav" as const, subtitle: null })),
      ...hits.map((h) => ({ href: h.href, title: h.title, group: GROUP_LABEL[h.kind], kind: h.kind, subtitle: h.subtitle })),
    ],
    [destinations, hits]
  );

  React.useEffect(() => setActive(0), [query]);

  function go(href: string) {
    setOpen(false);
    setQuery("");
    router.push(href);
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-2 rounded-md border border-input bg-card px-2.5 text-[13px] text-muted-foreground hover:bg-muted"
        aria-label="Search everything"
      >
        <Search className="size-3.5" />
        <span className="hidden sm:inline">Search</span>
        {/* The shortcut is ON the button. A palette nobody knows about is a
            palette nobody uses, and this is the only place it can be learned. */}
        <kbd className="hidden rounded border bg-muted px-1 font-sans text-[10px] sm:inline">⌘K</kbd>
      </button>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-foreground/30 backdrop-blur-[1px]" />
          <DialogPrimitive.Content
            className="fixed left-1/2 top-[12vh] z-[71] w-[min(38rem,92vw)] -translate-x-1/2 overflow-hidden rounded-lg border bg-card shadow-2xl"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, rows.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && rows[active]) {
                e.preventDefault();
                go(rows[active].href);
              }
            }}
          >
            <DialogPrimitive.Title className="sr-only">Search everything</DialogPrimitive.Title>
            <div className="flex items-center gap-2 border-b px-3">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search clients, people, documents, or a screen…"
                aria-label="Search"
                className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              {loading && <span className="text-xs text-muted-foreground">…</span>}
            </div>

            <div className="max-h-[52vh] overflow-y-auto p-1">
              {error && (
                <p className="px-3 py-3 text-[13px] text-danger" role="alert">
                  Search failed: {error}. That is different from finding nothing — the query did not run.
                </p>
              )}

              {!error && rows.length === 0 && (
                <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">
                  {query.trim().length < 2
                    ? "Type at least two characters."
                    : loading
                      ? "Searching…"
                      : "Nothing matched. Clients are found by name or website domain."}
                </p>
              )}

              {rows.map((r, i) => {
                const Icon = r.kind === "nav" ? ArrowRight : ICON[r.kind];
                const firstOfGroup = i === 0 || rows[i - 1].group !== r.group;
                return (
                  <React.Fragment key={`${r.group}-${r.href}-${i}`}>
                    {firstOfGroup && (
                      <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                        {r.group}
                      </div>
                    )}
                    <button
                      onMouseEnter={() => setActive(i)}
                      onClick={() => go(r.href)}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-[13px]",
                        i === active ? "bg-brand-muted text-foreground" : "hover:bg-muted"
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{r.title}</span>
                      {r.subtitle && (
                        <span className="hidden max-w-[45%] truncate text-xs text-muted-foreground sm:inline">
                          {r.subtitle}
                        </span>
                      )}
                      {i === active && <CornerDownLeft className="size-3 shrink-0 text-muted-foreground" />}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>

            <div className="flex items-center gap-3 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>↑↓ move</span>
              <span>↵ open</span>
              <span>esc close</span>
              <span className="ml-auto">
                Clients match on name or domain — the same rule as the Clients screen
              </span>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
