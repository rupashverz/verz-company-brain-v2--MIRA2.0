/**
 * Wrap a standalone HTML FRAGMENT into a real document.
 *
 * WHY THIS EXISTS. `/admin/roadmap` and `/admin/architecture` serve
 * hand-written HTML from `content/`, and both files are fragments: they open at
 * `<title>` with no `<!doctype>`, `<html>` or `<head>`. That is deliberate for
 * `architecture.html`, which is ALSO published as an artifact where the
 * skeleton is supplied at publish time — one file, two destinations, and a
 * doctype in the file would break the second one.
 *
 * Browsers imply the missing elements, which is why both pages looked fine.
 * Three things do not survive being implied, and all three were missing:
 *
 *   - **The favicon.** Rupash, 2026-08-21: *"I still can't see the favicon
 *     icon here"*, naming both routes. `app/favicon.ico` gives every NEXT-
 *     RENDERED page a `<link rel="icon">`; a route handler returning a string
 *     gets nothing, and the browser's bare-`/favicon.ico` fallback is not
 *     something to rely on — Chrome caches the absence of one, so a page that
 *     shipped without an icon keeps showing none long after it has one.
 *   - **The viewport.** The roadmap page had no `<meta name="viewport">`, so a
 *     phone rendered it at desktop width and scaled it down. A 3,300-line
 *     document was unreadable on the device most likely to be reading it on
 *     the way to a meeting.
 *   - **`color-scheme`.** Without it the browser paints its own white canvas
 *     behind a dark page, which flashes on load and shows through anywhere the
 *     page does not paint.
 *
 * THE ICON HREF CARRIES A VERSION. Favicons are cached harder than anything
 * else a browser stores, and by the domain rather than the page, so a stale one
 * survives a deploy, a hard refresh and often a restart. Bumping `v` is the
 * only reliable way to make a browser look again.
 */

/** Bump when the icon file itself changes. */
const ICON_VERSION = "1";

export function wrapFragment(fragment: string, opts?: { lang?: string }): string {
  // Already a full document — a future file might gain one — so do not double-wrap.
  if (/^\s*<!doctype/i.test(fragment)) return fragment;

  return (
    `<!doctype html><html lang="${opts?.lang ?? "en"}"><head>` +
    `<meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    `<link rel="icon" href="/favicon.ico?v=${ICON_VERSION}" sizes="any">` +
    // The fragment opens with its own <title> and <link>/<style> tags, which
    // belong in the head. Everything after them is body content; browsers move
    // it there themselves, and doing it properly would mean parsing the file
    // on every request to serve a page that changes a few times a week.
    `</head><body>${fragment}</body></html>`
  );
}
