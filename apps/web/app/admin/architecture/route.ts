import fs from "node:fs";
import path from "node:path";
import { getAdminSession } from "@/lib/admin/guard";

export const dynamic = "force-dynamic";

/**
 * The Company Brain Blueprint, readable in the console.
 *
 * Same arrangement as `/admin/roadmap` and for the same reasons, which are
 * written out in full in that file: a route handler rather than `public/`,
 * because `middleware.ts` matching is configuration and a static file is one
 * rename away from being world-readable; the session re-checked HERE rather
 * than trusted from the matcher; and a 404 rather than a 401 so a non-admin
 * cannot tell this route from one that does not exist.
 *
 * WHAT THIS PAGE IS, AND HOW IT DIFFERS FROM THE ROADMAP PAGE. `roadmap.html`
 * is GENERATED from `docs/ROADMAP.md` by `npm run roadmap:build`, so the two
 * cannot drift. This one is **hand-authored**, because it is a designed
 * document — a drawn system map, a technology table, a set of comparisons —
 * and rendering it from markdown would lose exactly the part that makes it
 * worth having.
 *
 * That means it CAN drift from `docs/ARCHITECTURE_DECISION.md`, which is the
 * text of record. Two things keep that honest rather than hoping:
 *
 *   - `content/architecture.html` is the ONE source. The published artifact at
 *     claude.ai is deployed from this exact file, not from a copy, so the page
 *     Rupash opens here and the page he opens there are the same bytes.
 *   - `npm run architecture:check` compares the two and names what the ADR
 *     says that this page does not. It is a REPORT, not a gate: the blueprint
 *     is deliberately a summary and will always be shorter, so a hard check
 *     would either fail forever or have to be so loose it never fired.
 *
 * If the two ever disagree on a FACT, `docs/ARCHITECTURE_DECISION.md` wins and
 * this page is wrong. Said here because a designed page reads as authoritative
 * whether or not it is.
 */
export async function GET() {
  const session = await getAdminSession();
  if (!session.isAdmin) {
    return new Response("Not found", { status: 404 });
  }

  // Committed, and pulled into the serverless bundle by
  // `outputFileTracingIncludes` in next.config.js — a runtime `readFileSync`
  // is invisible to Next's tracer, so without that entry this throws ENOENT in
  // production while working perfectly in dev.
  const file = path.join(process.cwd(), "content", "architecture.html");

  let html: string;
  try {
    html = fs.readFileSync(file, "utf8");
  } catch {
    return new Response(
      "The architecture page is missing. Expected content/architecture.html — check the outputFileTracingIncludes entry in next.config.js and redeploy.",
      { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } }
    );
  }

  // The file is a fragment: it opens at <title> and has no <html>/<body>, so
  // that the SAME bytes can be published as an artifact, where that skeleton
  // is supplied at publish time. Browsers imply the missing elements, but the
  // charset and colour-scheme hints do not survive being implied, and without
  // the second one the browser paints a white canvas behind a dark page.
  const doc = html.startsWith("<!doctype")
    ? html
    : `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<meta name="color-scheme" content="light dark">` +
      `</head><body>${html}</body></html>`;

  return new Response(doc, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, max-age=0",
    },
  });
}
