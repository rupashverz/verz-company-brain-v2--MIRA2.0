"use client";

import * as React from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Bookmark, BookmarkPlus, Trash2, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { cn } from "@/lib/ui";

interface SavedView {
  id: string;
  name: string;
  params: string;
  created_at: string;
  created_by_name: string | null;
}

/**
 * Name the URL you are looking at, and come back to it later.
 *
 * WHY THIS WAS ALREADY CHEAP TO BUILD. Six screens read their filters from
 * the URL rather than component state — deliberately, per
 * lib/admin/list-controls.tsx's own header, so a filtered view "has to be a
 * link". A saved view is nothing more than that link with a name on it: this
 * component's whole job is `searchParams.toString()` in, a labelled button
 * that navigates back to `pathname + "?" + params` out.
 *
 * ONE INSTANCE PER SCREEN, RATHER THAN A GLOBAL PICKER. Clients' saved views
 * are meaningless on Refusals — the query params do not even mean the same
 * thing across screens (`q` on Clients searches a company; `q` on Knowledge
 * searches a document title). Screen-scoped is not a limitation here, it is
 * the reason this can be one component instead of six bespoke ones.
 */
export function SavedViews({ screen }: { screen: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const toast = useToast();
  const confirmAction = useConfirm();

  const [views, setViews] = React.useState<SavedView[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/saved-views?screen=${encodeURIComponent(screen)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setViews(json.views ?? []);
    } catch (e) {
      // A failed load says nothing rather than an error banner on every list
      // page — saved views are a convenience, and losing them for one visit
      // must not read as the whole screen being broken.
      console.error("[saved-views] could not load", e);
    } finally {
      setLoaded(true);
    }
  }, [screen]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const currentParams = searchParams.toString();
  // Nothing to save when the screen is already at its default — a view that
  // opens to "no filter" is not a view, it is just the screen, and offering
  // to save it would be a button that does nothing useful.
  const hasFilter = currentParams.length > 0;

  async function saveCurrent() {
    const result = await confirmAction({
      title: "Save this view",
      body: "Anyone with the console can open it from here — it is the current search, sort and filters, nothing else.",
      confirmLabel: "Save",
      prompt: { label: "Name", placeholder: "Suspended contractors", required: true },
    });
    if (!result) return;

    setBusy(true);
    try {
      const res = await fetch("/api/admin/saved-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ screen, name: result.value, params: currentParams }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      toast.success(`Saved "${result.value}".`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(v: SavedView) {
    const ok = await confirmAction({
      title: `Delete "${v.name}"?`,
      destructive: true,
      confirmLabel: "Delete",
      consequences: ["Anyone using this saved view loses the shortcut; the underlying data is untouched."],
    });
    if (!ok) return;

    setBusy(true);
    try {
      const res = await fetch(`/api/admin/saved-views?id=${encodeURIComponent(v.id)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      toast.success(`Deleted "${v.name}".`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Nothing to show and nothing worth saving: render nothing rather than a
  // permanently-disabled button that answers a question nobody asked.
  if (loaded && views.length === 0 && !hasFilter) return null;

  return (
    <div className="flex items-center gap-1">
      {views.length > 0 && (
        <DropdownMenuPrimitive.Root>
          <DropdownMenuPrimitive.Trigger asChild>
            <Button size="sm" variant="outline">
              <Bookmark className="size-3.5" />
              Views
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuPrimitive.Trigger>
          <DropdownMenuPrimitive.Portal>
            <DropdownMenuPrimitive.Content
              align="end"
              sideOffset={6}
              className="z-[60] w-64 rounded-lg border bg-card p-1 shadow-xl"
            >
              <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                Saved views
              </div>
              {views.map((v) => (
                <div
                  key={v.id}
                  className={cn(
                    "group flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-muted"
                  )}
                >
                  <DropdownMenuPrimitive.Item
                    onSelect={() => router.push(v.params ? `${pathname}?${v.params}` : pathname)}
                    className="min-w-0 flex-1 cursor-pointer select-none truncate rounded-md px-1.5 py-1 text-[13px] outline-none"
                    title={v.created_by_name ? `Saved by ${v.created_by_name}` : undefined}
                  >
                    {v.name}
                  </DropdownMenuPrimitive.Item>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(v);
                    }}
                    disabled={busy}
                    aria-label={`Delete "${v.name}"`}
                    className="shrink-0 rounded p-1 text-muted-foreground opacity-0 hover:text-danger group-hover:opacity-100"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))}
            </DropdownMenuPrimitive.Content>
          </DropdownMenuPrimitive.Portal>
        </DropdownMenuPrimitive.Root>
      )}
      {hasFilter && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={saveCurrent} title="Save the current search, sort and filters">
          <BookmarkPlus className="size-3.5" />
          Save view
        </Button>
      )}
    </div>
  );
}
