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
        ],
      },
    ];
  },
};

module.exports = nextConfig;
