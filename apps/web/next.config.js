/**
 * Security headers, added 2026-08-17 (roadmap §2.10.1.2). There were none
 * before, on an app whose admin console can move roles, export the client list
 * and edit the prompt 126 people depend on.
 *
 * `frame-ancestors 'none'` is the one that closes a real hole rather than
 * tidying: without it the console is framable, and every destructive control in
 * it is a click away from being driven by a page the admin cannot see.
 * `X-Frame-Options` sits beside it for anything that still reads the old header.
 *
 * `Referrer-Policy: same-origin`, not the browser default. Admin URLs carry
 * their state in the query string on purpose (`?q=`, `?table=…&id=…`) so a
 * finding can be sent as a link, and the Platform screen links out to GitHub.
 * The default would hand the origin plus path of an internal console to every
 * external site an admin clicks through to.
 *
 * NO `script-src` YET, deliberately. Next injects inline bootstrap scripts, so
 * a strict script policy needs nonces threaded through the document before it
 * can be turned on, and a CSP that has to be relaxed to `unsafe-inline` to work
 * is a header that reads as protection while providing none. Tracked as its own
 * item rather than shipped broken.
 */

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  /**
   * `/admin/roadmap` reads content/roadmap.html at request time. A runtime
   * readFileSync is invisible to Next's dependency tracer, so without this the
   * file is simply absent from the serverless bundle and the route throws
   * ENOENT in production while working perfectly in dev — the worst shape of
   * bug this repo keeps finding, where local success proves nothing.
   *
   * It is NOT in public/ on purpose: middleware.ts matches only `/`,
   * `/admin/:path*` and the two API prefixes, so a static file would be served
   * to anyone who guessed the URL. See the route's own header.
   */
  experimental: {
    outputFileTracingIncludes: {
      "/admin/roadmap": ["./content/**"],
      "/admin/architecture": ["./content/**"],
    },
  },

  /**
   * PLAYWRIGHT IS OPTIONAL AND MUST STAY THAT WAY.
   *
   * `lib/site-health/browser-check.mjs` submits a client's contact form in a
   * real browser, which catches the front-end breakage a plain POST cannot
   * see. It cannot run on Vercel's serverless functions, so it is imported
   * dynamically inside a try/catch and reports "not attempted" when absent.
   *
   * Webpack resolves a literal `import("playwright")` at BUILD time regardless
   * of the try/catch, so the build failed outright on a package that is
   * deliberately not installed — the optionality was real at runtime and
   * fictional at build time. Marking it external leaves the import to be
   * resolved when the line actually runs: it throws on Vercel and is caught,
   * and it resolves on the VPS once `npm i playwright` has been run there.
   *
   * If this list ever grows, the rule is the same: only packages that are
   * genuinely absent by design belong here.
   */
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.externals = [...(config.externals || []), "playwright"];
    }
    return config;
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
          {
            // Vercel terminates TLS and redirects http already; this stops the
            // first request of a session being the one that travels in clear.
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            // NOTHING SET THIS UNTIL 2026-08-29 — no header, no robots.txt, no
            // meta tag anywhere in the repo. Rupash's note 13: "The URLs should
            // not be crawled propagate or visible in Google or anywhere."
            //
            // What was actually indexable is small but real: `/` redirects to
            // `/login`, which returns 200, and Googlebot follows redirects. The
            // root layout's metadata then describes the system in plain language
            // — "MIRA-Web: the web agent for the Verz Company Brain" — beside an
            // admin console at a guessable path. Not a data leak; reconnaissance.
            //
            // A HEADER, not a meta tag, because a meta tag needs an HTML head:
            // /admin/roadmap and /admin/architecture build theirs by hand in
            // lib/document-shell.ts, and /api/health returns JSON with no head at
            // all. One header on "/:path*" covers pages, route handlers and JSON
            // alike — and covers the next public route by EXISTING rather than by
            // somebody remembering, which is the same argument the guard file
            // makes about matchers being one rename from wrong.
            //
            // A robots.txt is NOT a substitute and would be worse alone: a
            // `Disallow: /` stops a crawler FETCHING the page, so it never reads
            // this header, and a URL can still be indexed from an inbound link it
            // never crawled. If one is added for the LLM crawlers the note also
            // names (GPTBot, ClaudeBot, PerplexityBot, CCBot honour user-agent
            // rules), it must come AFTER this and must not disallow these paths.
            key: "X-Robots-Tag",
            value: "noindex, nofollow, noarchive, nosnippet, noimageindex",
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
