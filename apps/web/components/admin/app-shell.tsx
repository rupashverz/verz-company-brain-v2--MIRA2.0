"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  GraduationCap,
  Activity,
  CalendarClock,
  LayoutDashboard,
  Building2,
  Globe,
  Bot,
  Users,
  ShieldCheck,
  BookOpen,
  Cpu,
  Plug,
  ClipboardList,
  Gauge,
  HeartPulse,
  Database,
  SlidersHorizontal,
  MessagesSquare,
  MessageSquareText,
  ShieldX,
  Menu,
  X,
  Moon,
  Sun,
  Network,
  ListChecks,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/ui";
import { VerzLogo } from "@/components/brand/verz-logo";
import { SignOut } from "@/app/sign-out";
import { ToastProvider } from "@/components/ui/toast";
import { CommandPalette } from "@/components/admin/command-palette";
import { ConfirmProvider } from "@/components/ui/confirm";

/**
 * The console shell. Roadmap §2.10.5.1 and §2.10.2.3.
 *
 * THE NAV IS GROUPED, and the grouping is the information architecture Rupash
 * asked for: *"instead should have separate sub pages under platform"*. One
 * flat list of seven links could not say that Assistants and Roles are things
 * you CONFIGURE while the audit log is something that HAPPENED, so Platform
 * became the page everything landed on. Two headed groups say it without a
 * word of explanation.
 *
 * Only routes that exist are linked. The rest of the split (Connections,
 * Backups, Site health, Settings, Questions, Refusals, Cost) lands as those
 * pages are built, rather than shipping a nav full of 404s to demonstrate an
 * intention.
 *
 * THE SIDEBAR COLLAPSES, which is the whole of §2.1.6. It was a fixed 200px
 * that ate half a 390px screen, and the tables ran off the side. It is now off
 * canvas below `lg` with a button, and the state is local rather than
 * persisted: a phone user wants it shut after every tap, and a desktop user
 * never sees the button.
 */

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Marks the item active for any deeper path, not just an exact match. */
  deep?: boolean;
}

const OVERVIEW: NavItem = { href: "/admin", label: "Overview", icon: LayoutDashboard };

/**
 * Clients sit beside Overview rather than inside a group, because they are not
 * something you configure and not something that happened — they are the
 * subject the whole system is about, and burying that under a heading would be
 * the information architecture saying otherwise.
 */
const CLIENTS: NavItem = { href: "/admin/clients", label: "Clients", icon: Building2, deep: true };

/**
 * Websites sits beside Clients for the same reason Clients sits beside
 * Overview: it is a subject, not a setting. All three source systems attach
 * their records to a DOMAIN — Laravel hangs maintenance off project_url, Lark
 * hangs hosting and SSL off the domain line, Freshdesk tickets are about a
 * domain — so "what is the story of this site" is a first-class question, not a
 * filter on the client list. Roadmap §14.
 */
const WEBSITES: NavItem = { href: "/admin/websites", label: "Websites", icon: Globe, deep: true };

/**
 * 16.A.10. Beside Clients and Websites rather than under Configure, because a
 * renewal is work somebody does, not a setting somebody changes. 615 cycles
 * today, 19 of them already past their due date — which is the number this
 * screen exists to stop being invisible.
 */
const RENEWALS: NavItem = { href: "/admin/renewals", label: "Renewals", icon: CalendarClock, deep: true };

const GROUPS: { heading: string; items: NavItem[] }[] = [
  {
    heading: "Configure",
    items: [
      { href: "/admin/assistants", label: "Assistants", icon: Bot, deep: true },
      { href: "/admin/people", label: "People", icon: Users },
      { href: "/admin/roles", label: "Roles", icon: ShieldCheck },
      { href: "/admin/knowledge", label: "Knowledge", icon: BookOpen },
      // 16.E.6. Beside Knowledge, not inside it: this is the queue that FEEDS
      // Knowledge (candidate ticket shapes awaiting a human's approve/reject),
      // not a knowledge document itself. It shipped with 0124 and was reachable
      // only by typing the URL — the same gap the Programme group's own comment
      // already names for Architecture/Roadmap, recurring in a different group.
      { href: "/admin/synthesis", label: "Ticket synthesis", icon: Sparkles },
      // 16.F.53. Beside Ticket synthesis, for the same reason that one sits
      // beside Knowledge: both are approval queues that FEED what MIRA reads
      // from, not the thing being read. And this one shipped the same way —
      // `teaching_corrections` had an API route and a Lark producer since
      // 16.F.39 and no screen at all, so the queue was reachable by nobody.
      { href: "/admin/teaching", label: "Teaching", icon: GraduationCap },
      { href: "/admin/models", label: "Models", icon: Cpu },
    ],
  },
  {
    heading: "Platform",
    items: [
      { href: "/admin/platform", label: "Connections & syncs", icon: Plug },
      { href: "/admin/platform/site-health", label: "Site health", icon: HeartPulse },
      { href: "/admin/platform/backups", label: "Backups & export", icon: Database },
      { href: "/admin/platform/settings", label: "Settings", icon: SlidersHorizontal },
      { href: "/admin/platform/templates", label: "Messages", icon: MessageSquareText },
      { href: "/admin/security", label: "Security", icon: ShieldCheck },
    ],
  },
  {
    heading: "Activity",
    items: [
      { href: "/admin/activity/questions", label: "Questions", icon: MessagesSquare },
      // 16.E.1. Beside Quality, because they answer the same question from two
      // directions: Quality lists dead-end searches, this lists every signal
      // that needed nobody to press anything.
      { href: "/admin/signals", label: "Signals", icon: Activity },
      { href: "/admin/platform/quality", label: "Answer quality", icon: Gauge },
      { href: "/admin/activity/refusals", label: "Refusals", icon: ShieldX },
      { href: "/admin/platform/audit", label: "Audit log", icon: ClipboardList },
    ],
  },
  {
    // Two documents, not two screens. They were reachable only by typing the
    // URL, which is the same as not existing — the roadmap route shipped on
    // 2026-08-20 and was never linked from anywhere.
    heading: "Programme",
    items: [
      { href: "/admin/architecture", label: "Architecture", icon: Network },
      { href: "/admin/roadmap", label: "Roadmap", icon: ListChecks },
    ],
  },
];

function isActive(pathname: string, item: NavItem) {
  return item.deep ? pathname.startsWith(item.href) : pathname === item.href;
}

function ThemeToggle() {
  const [dark, setDark] = React.useState(false);

  React.useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  return (
    <button
      type="button"
      onClick={() => {
        const next = !dark;
        setDark(next);
        document.documentElement.classList.toggle("dark", next);
        // Read back by the blocking script in the root layout, so the next
        // page load paints in the right theme instead of flashing white.
        try {
          window.localStorage.setItem("brain-theme", next ? "dark" : "light");
        } catch {
          // Private browsing, or storage disabled. The toggle still works for
          // this page; it just will not be remembered, which is a better
          // outcome than a console that throws on a click.
        }
      }}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
    >
      {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  );
}

export function AppShell({
  email,
  children,
}: {
  email: string | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname() ?? "/admin";
  const [open, setOpen] = React.useState(false);

  // Close the drawer on navigation. Without this a phone tap opens the new
  // page behind a sidebar that is still covering it.
  React.useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const link = (item: NavItem) => {
    const active = isActive(pathname, item);
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors",
          active
            ? "bg-brand-muted font-medium text-brand"
            : "text-muted-foreground hover:bg-muted hover:text-foreground"
        )}
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{item.label}</span>
      </Link>
    );
  };

  return (
    <ToastProvider>
    <ConfirmProvider>
    <div className="min-h-screen bg-background">
      {/* Top bar on small screens only. */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-card px-3 lg:hidden">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-muted"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
        {/* Logo only. "Company Brain" beside it measured 350px of content
            against 296px available at a 320px viewport, and the wordmark
            already identifies the product. */}
        <VerzLogo width={80} />
        <span className="ml-auto flex items-center gap-2">
          <CommandPalette />
          <ThemeToggle />
        </span>
      </header>

      {open && (
        <div
          className="fixed inset-0 z-40 bg-foreground/20 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden
        />
      )}

      <div className="flex">
        <nav
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r bg-card transition-transform lg:sticky lg:top-0 lg:h-screen",
            // `max-lg:` rather than a base transform plus an `lg:` override.
            // The obvious spelling — `-translate-x-full` with `lg:translate-x-0`
            // to undo it — MEASURED WRONG at 1366px: both classes were present,
            // `lg:sticky` had applied, and the computed transform was still
            // matrix(1,0,0,1,-256,0). So the sidebar was off screen while the
            // 256px it reserves in the flex row stayed empty, on the widest
            // layout, where nobody is looking for a hamburger.
            //
            // Rather than depend on which of two same-specificity rules the
            // stylesheet happens to emit last, the transform now only EXISTS
            // below lg. Desktop has no transform rule at all, so there is
            // nothing to override and nothing to get the order wrong.
            open ? "max-lg:translate-x-0" : "max-lg:-translate-x-full"
          )}
          aria-label="Admin sections"
        >
          <div className="flex h-14 items-center gap-2 border-b px-4">
            {/* The real wordmark, not a two-letter stand-in. It was "CB" in a
                brand-orange square because there was no logo file in the repo;
                there is now. */}
            {/* Desktop only. The mobile drawer also carries a close button, which
                leaves 188px against the 214px the mark plus the name needs, and the
                name would clip to "Company Br…". On mobile the wordmark is already
                in the top bar; here the name is what the drawer is for. twMerge lets
                "hidden" beat the component's own "inline-flex". */}
            <VerzLogo width={84} className="hidden lg:inline-flex" />
            <div className="min-w-0 border-l pl-2.5">
              <div className="truncate font-display text-sm font-semibold leading-tight">Company Brain</div>
              <div className="truncate text-[11px] leading-tight text-muted-foreground">admin console</div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="ml-auto inline-flex size-7 items-center justify-center rounded-md hover:bg-muted lg:hidden"
              aria-label="Close menu"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Directly under the mark, above the nav, because the palette is
              faster than the nav for anything you can already name — and a
              shortcut nobody can see is a shortcut nobody uses. */}
          <div className="hidden px-3 pt-3 lg:block">
            <CommandPalette />
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {link(OVERVIEW)}
            {link(CLIENTS)}
            {link(WEBSITES)}
            {link(RENEWALS)}
            {GROUPS.map((group) => (
              <div key={group.heading} className="mt-5">
                <div className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  {group.heading}
                </div>
                <div className="flex flex-col gap-0.5">{group.items.map(link)}</div>
              </div>
            ))}
          </div>

          <div className="border-t p-3">
            {/* "Back to MIRA-Web" lived here and was removed 2026-08-21 on
                Rupash's note that it is redundant. It is: the console is not a
                sub-area of the chat, both are top-level, and the sidebar
                already lists every place worth going. A footer link out of the
                product is the shape you use when a page is a dead end. */}
            <div className="px-2.5">
              <div className="truncate text-[11px] text-muted-foreground" title={email ?? ""}>
                {email}
              </div>
            </div>
            {/* Sign out on its own row and labelled, not an icon tucked beside
                the theme toggle. It was missing entirely until 2026-08-21, and
                a control nobody can find is the same as one that is not there. */}
            <div className="mt-1.5 flex items-center gap-2 px-0.5">
              <SignOut variant="block" className="flex-1" />
              <span className="hidden lg:block">
                <ThemeToggle />
              </span>
            </div>
          </div>
        </nav>

        {/*
          FULL WIDTH, LEFT ALIGNED TO THE NAV. This was `mx-auto max-w-6xl`,
          which centres the page inside the main area, and on a wide screen
          that puts a band of empty space between the sidebar and the content.
          That is what Rupash saw and called a spacing problem.

          Measured at 1920: the nav ended at 256px, the content began at 505px,
          and 263px more went spare on the right. The console was using 69% of
          the width available to it, on screens where a data table wants every
          pixel it can get.

          A max-width belongs on PROSE, where a long line is genuinely harder
          to read, and those blocks carry their own `max-w-3xl`. It does not
          belong on a table of 126 people with seven columns. The cap here is
          generous rather than absent so an ultrawide monitor does not stretch
          a single row across 3000px.
        */}
        <main className="min-w-0 flex-1 px-4 py-6 lg:px-8 lg:py-8">
          <div className="max-w-[1600px]">{children}</div>
        </main>
      </div>
    </div>
    </ConfirmProvider>
    </ToastProvider>
  );
}
