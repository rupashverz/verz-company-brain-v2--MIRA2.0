"use client";

import * as React from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Columns3, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/ui";

/**
 * Which columns a data table shows, remembered per screen.
 *
 * BUILT ONCE, WIRED ONLY WHERE IT EARNS ITS KEEP. This repo has a standing
 * rule against ceremony: no search on a 2-row table, no pagination on a
 * 9-row one. The same measurement applies here — Clients, Websites, Audit and
 * Refusals carry 3-4 columns each, and a picker offering to hide one of four
 * is a control nobody will use. People is the one screen with real column
 * pressure: 7 columns including "Resolved capabilities", which the design
 * system already had to fight to keep to one line (44-56px rows, per
 * CLAUDE.md). That is the shape a picker helps.
 *
 * PERSISTS THE HIDDEN SET, NOT THE VISIBLE ONE. A column added to the table
 * later — a new capability column, say — should default to showing, the same
 * way a new setting defaults to its safe value rather than silently
 * inheriting whatever an old visible-list happened to contain. Storing what
 * is hidden means "nothing chosen yet" and "everything chosen" read the same
 * way: an empty set.
 *
 * LOCALSTORAGE, NOT A DATABASE ROW. This is a per-person, per-browser display
 * preference with no meaning to audit and nothing another admin needs to see
 * — the opposite of a saved view, which names a filtered slice of real data
 * and is exactly the kind of thing worth a row. Keying by screen name keeps
 * two lists from fighting over the same storage slot.
 */

export interface ColumnDef {
  key: string;
  label: string;
  /** Columns nobody can hide — the identity column, and any selection UI. */
  locked?: boolean;
}

function storageKey(screen: string) {
  return `admin:hidden-columns:${screen}`;
}

export function useColumnVisibility(screen: string, columns: ColumnDef[]) {
  const [hidden, setHidden] = React.useState<Set<string>>(new Set());

  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey(screen));
      if (raw) {
        const keys = new Set(columns.map((c) => c.key));
        // A stored key the current column set no longer has is dropped
        // silently rather than kept around — the table changed shape since
        // this was saved, and re-hiding a column that does not exist any
        // more would just be dead state nobody could ever see or clear.
        setHidden(new Set((JSON.parse(raw) as string[]).filter((k) => keys.has(k))));
      }
    } catch {
      // A corrupt or blocked localStorage read means "show everything",
      // which is the safe direction to fail in — never the opposite of a
      // picker silently hiding columns nobody chose to hide.
    }
    // Deliberately once per screen: `columns` is a literal array built fresh
    // on every render, and depending on it would re-read storage every
    // render for no reason.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  const toggle = React.useCallback(
    (key: string) => {
      setHidden((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        try {
          window.localStorage.setItem(storageKey(screen), JSON.stringify([...next]));
        } catch {
          /* best-effort; the in-memory state still applies for this session */
        }
        return next;
      });
    },
    [screen]
  );

  const reset = React.useCallback(() => {
    setHidden(new Set());
    try {
      window.localStorage.removeItem(storageKey(screen));
    } catch {
      /* nothing to fall back to; in-memory state is already reset */
    }
  }, [screen]);

  const isVisible = React.useCallback((key: string) => !hidden.has(key), [hidden]);

  return { isVisible, toggle, reset, hiddenCount: hidden.size };
}

export function ColumnPicker({
  columns,
  isVisible,
  toggle,
  reset,
  hiddenCount,
}: {
  columns: ColumnDef[];
  isVisible: (key: string) => boolean;
  toggle: (key: string) => void;
  reset: () => void;
  hiddenCount: number;
}) {
  const toggleable = columns.filter((c) => !c.locked);
  // A picker over zero optional columns would offer nothing to press —
  // callers should not reach this state (see the measurement above), but the
  // component stays honest about it rather than rendering an empty menu.
  if (toggleable.length === 0) return null;

  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        <Button size="sm" variant="outline">
          <Columns3 className="size-3.5" />
          Columns
          {hiddenCount > 0 && (
            <span className="ml-0.5 rounded-full bg-muted px-1.5 text-[11px] tabular">
              {columns.length - hiddenCount}/{columns.length}
            </span>
          )}
        </Button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align="end"
          sideOffset={6}
          className="z-[60] w-56 rounded-lg border bg-card p-1 shadow-xl"
        >
          <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
            Show columns
          </div>
          {toggleable.map((c) => {
            const on = isVisible(c.key);
            return (
              <DropdownMenuPrimitive.Item
                key={c.key}
                // Keep the menu open on selection: toggling three columns in a
                // row should not mean three re-opens of the same menu.
                onSelect={(e) => {
                  e.preventDefault();
                  toggle(c.key);
                }}
                className={cn(
                  "flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none",
                  "hover:bg-muted focus:bg-muted"
                )}
              >
                <span className="flex size-3.5 items-center justify-center">
                  {on && <Check className="size-3.5 text-brand" />}
                </span>
                {c.label}
              </DropdownMenuPrimitive.Item>
            );
          })}
          {hiddenCount > 0 && (
            <>
              <DropdownMenuPrimitive.Separator className="my-1 border-t" />
              <DropdownMenuPrimitive.Item
                onSelect={(e) => {
                  e.preventDefault();
                  reset();
                }}
                className="cursor-pointer select-none rounded-md px-2 py-1.5 text-[13px] text-muted-foreground outline-none hover:bg-muted focus:bg-muted"
              >
                Show all
              </DropdownMenuPrimitive.Item>
            </>
          )}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
