import type { Metadata } from "next";
import { Inter, Poppins } from "next/font/google";
import "./globals.css";

/**
 * Both faces are loaded by `next/font`, which downloads and SELF-HOSTS them at
 * build time. No request leaves the browser for a font, so nothing here needs a
 * `font-src` exception in the CSP added in §2.10.1.2, and the console does not
 * depend on Google being reachable to render legibly.
 *
 * Poppins is the Verz brand face and carries headings only; Inter carries body
 * text and every table. The reasoning is in tailwind.config.ts: a geometric
 * display font is the wrong tool for 126 rows at 12px.
 */
const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const poppins = Poppins({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-poppins",
  display: "swap",
});

export const metadata: Metadata = {
  // MIRA-Web is the web-facing agent, the sibling of MIRA in Lark. Same
  // assistant, same data, same permissions — a different door. Naming the
  // surfaces separately matters now that there will be more of them (TIRA and
  // beyond): "the web UI" is not a name you can grant someone access to.
  title: "MIRA-Web — Verz Company Brain",
  description:
    "MIRA-Web: the web agent for the Verz Company Brain. MIRA answers in Lark; MIRA-Web answers here.",
  // A SECOND, VERSIONED LINK BESIDE THE ONE THE CONVENTION EMITS. I removed
  // this once for being a duplicate and had to put it back, so the reasoning
  // is here rather than the conclusion.
  //
  // `app/favicon.ico` already emits `<link rel="icon" href="/favicon.ico">` on
  // every page Next renders, and that markup was correct all along — `/admin`
  // was never missing a link. It was missing an ICON, because **Chrome's
  // favicon cache is keyed by URL and is not the HTTP cache**: it survives a
  // hard reload, and this app served no icon for weeks, so every browser that
  // visited holds a cached "there isn't one" against that exact URL. Nothing
  // the server sends at `/favicon.ico` will dislodge it. Only a URL the
  // browser has never asked for will.
  //
  // The duplicate is harmless where it would normally be a smell: both links
  // resolve to the SAME file, so whichever the browser picks the image is
  // identical, and the cost is one 1,150-byte request. A stale cache entry is
  // not harmless.
  //
  // Keep `v` identical to ICON_VERSION in `lib/document-shell.ts`. Same URL
  // everywhere means one cache entry for the whole console, rather than one
  // per surface.
  icons: { icon: [{ url: "/favicon.ico?v=1", sizes: "any" }] },
};

/**
 * The theme has to be decided BEFORE first paint or the console flashes white
 * on every navigation for anyone using dark mode, which is worse than not
 * offering it. This is the one place an inline script earns its keep: it runs
 * ahead of the stylesheet, reads the stored choice, and falls back to the
 * operating system's. `suppressHydrationWarning` on <html> is required because
 * the class it adds is legitimately absent from the server's render.
 */
const THEME_SCRIPT = `
try {
  var stored = window.localStorage.getItem("brain-theme");
  var dark = stored ? stored === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  if (dark) document.documentElement.classList.add("dark");
} catch (e) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${poppins.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="font-sans">{children}</body>
    </html>
  );
}
