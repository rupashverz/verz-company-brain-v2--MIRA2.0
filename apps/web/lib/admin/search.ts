import { isVerzOwnDomain } from "@/lib/verz-domains";
import { supabaseService } from "@/lib/supabase";
// The SQL function's JS twin, already proven to agree with it on all 3,599
// real rows by scripts/check-domain-parity.mjs. Reused rather than
// reimplemented: a third normaliser is how two callers come to disagree about
// what a domain is.
import { canonicalDomain } from "@/scripts/canonical-domain.mjs";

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
 * `clients.name_searchable` (0057) is built by the Postgres `searchable_name()`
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
  const raw = rawNeedle.trim();
  if (!raw) return null;

  const needle = normaliseNeedle(raw);

  // THE DOMAIN PATH, and the bug it fixes.
  //
  // Rupash, 2026-08-18: "generally we search by domain name and we should be
  // able to find it". Typing a full domain found NOTHING — not the email-domain
  // case, the ordinary one. `carecorner.org.sg` returned zero while
  // `websites.domain` held exactly that string, because the needle was
  // de-dotted to `carecornerorgsg` and compared with ilike against a value
  // that still had its dots.
  //
  // That is the SAME SHAPE as the bug 0057 exists for: a normalisation applied
  // to one side only, which reads as working for as long as nobody types it
  // the other way round. "carecorner" worked, so the whole thing looked fine.
  //
  // So the domain column is searched with the domain as written, canonicalised
  // the way the database canonicalises it, AND with the de-dotted needle, which
  // is what lets a bare "carecorner" still find carecorner.org.sg.
  const typedEmail = raw.includes("@") ? raw.toLowerCase() : null;
  const domain = canonicalDomain(typedEmail ? typedEmail.split("@").pop() : raw) as string | null;

  const supabase = supabaseService();

  // Each lookup maps its own rows to client ids as it resolves. A Supabase
  // query builder is thenable but is not a Promise, so `.then()` here is what
  // turns it into one — and it keeps the loose typing this repo already
  // settled on: a hand-rolled structural type for these chains sends tsc into
  // "type instantiation is excessively deep".
  //
  // Two lookups rather than one `or` across an embedded table: PostgREST
  // cannot filter a parent by a child's column inside `or`, and pretending
  // otherwise returns everything while looking like it searched.
  // PromiseLike, not Promise: the builder's own `then` returns its thenable
  // rather than a real Promise, and `Promise.all` is happy with either.
  //
  // EVERY LOOKUP BELOW CHECKS ITS OWN `error`, AND THAT IS THE POINT OF THIS
  // BLOCK, not decoration. The version this replaces read `r.data ?? []` and
  // dropped `r.error` on the floor. PostgREST answers an unknown column with an
  // ERROR and null data — so the swallow turned a hard failure into a confident
  // "no matches", and the first lookup here spent its life querying
  // `clients.searchable_name`, a column that does not exist. It is
  // `name_searchable`; `searchable_name()` is the FUNCTION that generates it,
  // and the two got crossed.
  //
  // Measured before fixing: 2,067 of 3,485 clients — 59.3% — could not be found
  // by typing their own name. They were reachable only when the name happened
  // to appear inside a domain or a contact's email address. "Toppan Forms",
  // "Incisive Law LLC" and "The Maia Concept" all returned nothing.
  //
  // A search that finds nothing and a search that is broken must not look the
  // same from the outside. Throwing is deliberate: this screen already throws
  // on its own query's error two files over, and an admin console that quietly
  // under-reports is the failure this project keeps paying for.
  const parts: PromiseLike<string[]>[] = [
    supabase
      .from("clients")
      .select("id")
      .ilike("name_searchable", `%${needle}%`)
      .limit(limit)
      .then((r) => {
        if (r.error) throw new Error(`client search (clients.name_searchable): ${r.error.message}`);
        return (r.data ?? []).map((x) => x.id as string);
      }),
    supabase
      .from("websites")
      .select("client_id")
      .ilike("domain", `%${needle}%`)
      .limit(limit)
      .then((r) => {
        if (r.error) throw new Error(`client search (websites.domain): ${r.error.message}`);
        return (r.data ?? []).map((x) => x.client_id as string);
      }),
  ];

  if (domain) {
    // The website itself, matched on the domain as typed.
    parts.push(
      supabase
        .from("websites")
        .select("client_id")
        .ilike("domain", `%${domain}%`)
        .limit(limit)
        .then((r) => {
          if (r.error) throw new Error(`client search (websites.domain, typed): ${r.error.message}`);
          return (r.data ?? []).map((x) => x.client_id as string);
        })
    );
    // AND THE MAIL DOMAIN. A bare domain is also an EMAIL domain — the gap the
    // trace harness found within an hour of being built: Sree Narayana Mission
    // has four contacts at @snm.org.sg and its website at
    // sreenarayanamission.org, so the one thing somebody would naturally type
    // was the one thing that found nothing. Anchored to `@` so it is a suffix
    // match rather than a substring, which is what keeps it precise.
    //
    // …EXCEPT FOR VERZ'S OWN DOMAINS. Searching `verzdesign.com` returned 14
    // clients, 10 of them unrelated, because Verz staff are recorded as the
    // contact on client records: hou@verzdesign.com is a contact on six
    // different clients, henry@ on four. The mail-domain inference is "people
    // at this address work for this company", which is true of a client's own
    // domain and never true of ours. Same rule as INFRA_DOMAINS in the
    // Freshdesk sync, which was already excluding Verz's monitoring service and
    // registrar for exactly this reason.
    //
    // The WEBSITE path above is untouched, so `verzdesign.com` still finds VERZ
    // DESIGN PTE LTD — through the domain it actually owns, which is the honest
    // route.
    if (!isVerzOwnDomain(domain)) {
      parts.push(
        supabase
          .from("contacts")
          .select("client_id")
          .ilike("email", `%@${domain}`)
          .limit(limit)
          .then((r) => {
            if (r.error) throw new Error(`client search (contacts.email, mail domain): ${r.error.message}`);
            return (r.data ?? []).map((x) => x.client_id as string);
          })
      );
    }
  }

  // A whole address pasted in, which is how somebody arrives from an email
  // thread. Exact, not fuzzy: a contact is identified by their address, never
  // by their name — that rule cost this project 425 fused client records.
  if (typedEmail) {
    parts.push(
      supabase
        .from("contacts")
        .select("client_id")
        .eq("email", typedEmail)
        .limit(limit)
        .then((r) => {
          if (r.error) throw new Error(`client search (contacts.email, exact): ${r.error.message}`);
          return (r.data ?? []).map((x) => x.client_id as string);
        })
    );
  }

  const ids = new Set<string>();
  for (const group of await Promise.all(parts)) {
    for (const id of group) if (id) ids.add(id);
  }
  return [...ids];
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
