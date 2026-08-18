import { supabaseService } from "@/lib/supabase";

/**
 * One implementation of "what does this console find", used by the Clients
 * screen and by the ⌘K palette.
 *
 * WHY IT IS EXTRACTED RATHER THAN COPIED. This repo's most expensive recurring
 * failure is two callers disagreeing about whether a client exists: the CLI
 * eval suite and the console Test button scoring the same prompt differently,
 * `readFixtureDates()` fixed inline in one place and left drifting in another,
 * `search_clients` de-spacing one direction only. A palette that searched
 * slightly differently from the Clients list would be the same bug in a new
 * costume, and the symptom — "I typed the name and it found nothing" — is
 * indistinguishable from the client genuinely not being there.
 *
 * NORMALISATION GOES THROUGH THE SAME SHAPE AS THE GENERATED COLUMN.
 * `clients.searchable_name` (0057) is built by the Postgres `searchable_name()`
 * function: lower-cased, everything but letters and digits removed. The needle
 * gets the identical treatment here, so "CareCorner", "Care Corner" and
 * "care-corner" all reach the same row. Matching the raw name instead is
 * precisely the bug 0057 exists to fix.
 *
 * WHAT THIS IS NOT. The reasoner's `search_clients` tool is a THIRD, richer
 * implementation — it also matches contact names, contact email addresses, a
 * colleague's address at the same mail domain, and project names, because
 * those are the shapes people type at MIRA in a chat. That one is not folded
 * in here and this is not a claim that it has been. It lives inside
 * `executeBrainTool`'s switch rather than in a callable function, so sharing it
 * means extracting it first, and doing that carelessly would put the reasoner's
 * behaviour at risk to tidy up a search box. Recorded as an open item rather
 * than quietly left as a surprise: the console finds a client by NAME or
 * DOMAIN; MIRA finds them by rather more.
 */

/** The same normalisation `searchable_name()` applies in the database. */
export function normaliseNeedle(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Client ids matching a needle by name or by any of their websites' domains.
 *
 * Returns null when there is nothing to search for, which callers read as "no
 * filter" — distinct from an empty array, which means "searched, found
 * nothing". Collapsing those two is how a search for a nonexistent client ends
 * up listing every client.
 */
export async function matchClientIds(rawNeedle: string, limit = 500): Promise<string[] | null> {
  const needle = normaliseNeedle(rawNeedle);
  if (!needle) return null;

  const supabase = supabaseService();
  // Two lookups rather than one `or` across an embedded table: PostgREST
  // cannot filter a parent by a child's column inside `or`, and pretending
  // otherwise returns everything while looking like it searched.
  const [{ data: byName }, { data: byDomain }] = await Promise.all([
    supabase.from("clients").select("id").ilike("searchable_name", `%${needle}%`).limit(limit),
    supabase.from("websites").select("client_id").ilike("domain", `%${needle}%`).limit(limit),
  ]);

  return [
    ...new Set([
      ...(byName ?? []).map((r) => r.id as string),
      ...(byDomain ?? []).map((r) => r.client_id as string).filter(Boolean),
    ]),
  ];
}

export interface SearchHit {
  kind: "client" | "person" | "document";
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
}

/**
 * Everything the palette can jump to, for one query.
 *
 * CAPPED HARD AND SAID SO. Five per group, because a palette is for going
 * somewhere you already have in mind, not for browsing — and thirty rows in a
 * dropdown is a worse list than the list screens, which have paging, sorting
 * and filters. Each group carries a "see all" row pointing at the real screen
 * when there are more, so the cap is never a silent truncation.
 */
export async function searchEverything(rawQuery: string): Promise<{
  hits: SearchHit[];
  more: { clients: boolean; people: boolean; documents: boolean };
}> {
  const q = rawQuery.trim();
  const empty = { hits: [], more: { clients: false, people: false, documents: false } };
  // Two characters minimum: a single letter matches most of 3,543 clients, and
  // the answer arrives slowly and helps nobody.
  if (q.length < 2) return empty;

  const supabase = supabaseService();
  const needle = normaliseNeedle(q);
  const PER_GROUP = 5;
  // One more than shown, so "there are others" is known rather than guessed.
  const PROBE = PER_GROUP + 1;

  const [clientIds, people, documents] = await Promise.all([
    matchClientIds(q, 200),
    supabase
      .from("employees")
      .select("id, full_name, email, role_key")
      .or(`full_name.ilike.%${q}%,email.ilike.%${q}%`)
      .limit(PROBE),
    supabase
      .from("knowledge_documents")
      .select("id, title, source")
      .ilike("title", `%${q}%`)
      .is("deleted_at", null)
      .limit(PROBE),
  ]);

  let clients: Array<{ id: string; name: string; status: string | null }> = [];
  if (clientIds && clientIds.length) {
    const { data } = await supabase
      .from("clients")
      .select("id, name, status")
      .in("id", clientIds.slice(0, 200))
      .order("name")
      .limit(PROBE);
    clients = data ?? [];
  }

  const hits: SearchHit[] = [
    ...clients.slice(0, PER_GROUP).map((c) => ({
      kind: "client" as const,
      id: c.id,
      title: c.name,
      subtitle: c.status ?? null,
      href: `/admin/clients/${c.id}`,
    })),
    ...(people.data ?? []).slice(0, PER_GROUP).map((p) => ({
      kind: "person" as const,
      id: p.id as string,
      title: (p.full_name as string) ?? "—",
      subtitle: (p.email as string) ?? null,
      href: `/admin/people/${p.id}`,
    })),
    ...(documents.data ?? []).slice(0, PER_GROUP).map((d) => ({
      kind: "document" as const,
      id: d.id as string,
      title: (d.title as string) ?? "—",
      subtitle: (d.source as string) ?? null,
      href: `/admin/knowledge?q=${encodeURIComponent((d.title as string) ?? "")}`,
    })),
  ];

  return {
    hits,
    more: {
      clients: clients.length > PER_GROUP || (clientIds?.length ?? 0) > PROBE,
      people: (people.data ?? []).length > PER_GROUP,
      documents: (documents.data ?? []).length > PER_GROUP,
    },
  };
}
