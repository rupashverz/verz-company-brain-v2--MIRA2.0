/**
 * A tool name turned into something a colleague can read.
 *
 * 16.A.4 put this inside `app/chat.tsx`. 16.A.15 needs the identical mapping on
 * the Lark card, and two copies of "what does `expiring_services` mean in
 * English" would drift the first time a tool is renamed — leaving the two
 * channels narrating the same work differently. One table, two callers.
 *
 * The names come from `brainTools` in lib/brain/tools.ts and are the model's
 * vocabulary, not a colleague's. An unknown name falls back to its own text
 * with the underscores taken out rather than to a generic "working…", so a tool
 * added later says something true about itself on the day it lands instead of
 * silently disappearing behind a placeholder — the same reason
 * `summariseToolResult` prints "(no summariser for X)" out loud.
 *
 * No imports and nothing non-erasable: this is loaded by a client component, by
 * a server route, and directly by raw Node from `evals/lark-card-stream.mjs`.
 */
export const TOOL_LABELS: Record<string, string> = {
  search_clients: "Searching client records",
  find_client: "Looking up the client",
  client_360: "Reading the client's full record",
  website_360: "Reading the website record",
  client_tickets: "Checking the client's ticket history",
  knowledge_search: "Searching Verz's SOPs",
  expiring_services: "Checking domain, hosting and SSL renewals",
  expiring_maintenance: "Checking maintenance contracts",
  portfolio_summary: "Summarising the portfolio",
  live_site_check: "Checking the site live",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replace(/_/g, " ");
}
