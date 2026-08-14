import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmToolDef } from "@/lib/brain/llm/types";
import { getClient360 } from "@/lib/brain/client360";

/**
 * The reasoner's tool set. Kept intentionally small — search_clients +
 * client_360 cover most of the nine v1 questions (contacts, websites,
 * domain/hosting/SSL expiry, recent tickets, man-hours) in one round trip
 * each, and knowledge_search covers the SOP-lookup questions. More tools
 * (recurring_issues, standalone domain_lookup) are additive later, not a
 * redesign, once real ticket volume makes a dedicated similarity search
 * worth its own tool.
 *
 * JSON Schema is hand-written rather than derived from Zod: only three
 * tools, each with 1-2 string params, doesn't earn a codegen dependency.
 */
export const brainTools: LlmToolDef[] = [
  {
    name: "search_clients",
    description:
      "Search for Verz clients. Matches broadly and on purpose, the way staff actually search: company name (full or short — 'ABC' finds 'ABC Pte Ltd'), a contact person's name (Laravel sometimes stores the contact instead of the company as the client name), website/domain in any format (with or without https://, www., or a trailing slash — all normalized before matching), project name, a contact's email address, or a colleague's email — searching one person's email also surfaces everyone else at the same @company-domain. Returns id, name, status and which signal(s) matched for each result. Use this first when the question names a client but you don't have their id yet, then pass the id to client_360 to pull all their domain/hosting/maintenance/ticket records together.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Company name, contact name, domain/URL in any format, project name, or email address (e.g. 'ABC', 'Suryadi', 'www.abc.com/', 'jane@abc.com').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "client_360",
    description:
      "Get everything Verz knows about one client: contacts, websites, maintenance plan(s) with man-hours used/remaining, domain/hosting/SSL/CDN expiry dates, and their 5 most recent support tickets. Use the client id from search_clients.",
    parameters: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "The client's Supabase id (uuid), from search_clients. An exact client name also works, but the uuid is preferred.",
        },
      },
      required: ["clientId"],
    },
  },
  {
    name: "knowledge_search",
    description:
      "Search Verz's internal SOPs, troubleshooting guides and policy documents by keyword. Use this for 'how do we handle X' process questions, not for client-specific data.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to search for, e.g. 'cloudflare cache'.",
        },
      },
      required: ["query"],
    },
  },
];

export async function executeBrainTool(
  supabase: SupabaseClient,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case "search_clients": {
      const rawQuery = String(args.query ?? "").trim();
      if (!rawQuery) return { matches: [] };

      type ClientRow = { id: string; name: string; status: string };
      const seen = new Map<string, ClientRow & { matched_via: string[] }>();
      const addMatch = (client: ClientRow | null | undefined, via: string) => {
        if (!client?.id) return;
        const existing = seen.get(client.id);
        if (existing) {
          if (!existing.matched_via.includes(via)) existing.matched_via.push(via);
        } else {
          seen.set(client.id, { ...client, matched_via: [via] });
        }
      };

      // Domains arrive in every combination staff actually type — with or
      // without https://, www., a trailing slash. `websites.domain` is a
      // generated column holding the canonical bare hostname (migration
      // 0009), so the stored side is already normalized; normalize the
      // query the same way and the two meet in the middle.
      // maintenance_plans.project_url has no such column, so that one still
      // needs a substring match against the raw value.
      const looksLikeDomain = /\./.test(rawQuery) && !rawQuery.includes("@");
      const bareDomain = looksLikeDomain
        ? rawQuery
            .toLowerCase()
            .trim()
            .replace(/^https?:\/\//, "")
            .replace(/^www\./, "")
            .replace(/[/?#\s].*$/, "")
        : null;
      const emailMatch = rawQuery.match(/^[^\s@]+@([^\s@]+\.[^\s@]+)$/);
      const emailDomain = emailMatch ? emailMatch[1].toLowerCase() : null;

      // Supabase's query builder is a PromiseLike, not a real Promise (no
      // .catch/.finally), so Promise.all rejects it outright — this helper
      // both normalizes that and gives every branch below one shared shape.
      // `any` on the row/data types matches the rest of this file's existing
      // approach (see the original byWebsite cast this replaced): without a
      // generated Database schema, supabase-js can't infer that a `!inner`
      // embed of a to-one relation is a single object, not an array.
      function runMatch(
        builder: PromiseLike<{ data: any[] | null }>,
        pick: (row: any) => ClientRow | null | undefined,
        via: string
      ): Promise<void> {
        return Promise.resolve(builder).then(({ data }) => {
          for (const row of data ?? []) addMatch(pick(row), via);
        });
      }

      const queries: Array<Promise<void>> = [
        // Company name, full or short — also catches the cases where
        // Laravel's client_name is actually a contact person's name.
        runMatch(
          supabase.from("clients").select("id, name, status").ilike("name", `%${rawQuery}%`).limit(15),
          (c: ClientRow) => c,
          "client_name"
        ),
        // Contact person's name.
        runMatch(
          supabase
            .from("contacts")
            .select("full_name, clients!inner(id, name, status)")
            .ilike("full_name", `%${rawQuery}%`)
            .limit(15),
          (c: { clients: ClientRow }) => c.clients,
          "contact_name"
        ),
        // Project name — often the company name, sometimes differs from
        // both clients.name and websites.name since Laravel denormalizes it.
        runMatch(
          supabase
            .from("maintenance_plans")
            .select("project_name, clients!inner(id, name, status)")
            .ilike("project_name", `%${rawQuery}%`)
            .limit(15),
          (p: { clients: ClientRow }) => p.clients,
          "project_name"
        ),
        // Former names of clients that were merged into another record.
        // Essential, not a nicety: when a duplicate is folded into the row
        // that holds the data, the surviving row often keeps a person's
        // name (Laravel filed "Michelle" against several companies'
        // websites), so the company name would otherwise become
        // unsearchable the moment the duplicate was removed.
        runMatch(
          supabase
            .from("client_aliases")
            .select("alias, clients!inner(id, name, status)")
            .ilike("alias", `%${rawQuery}%`)
            .limit(15),
          (a: { clients: ClientRow }) => a.clients,
          "former_name"
        ),
      ];

      if (bareDomain) {
        queries.push(
          runMatch(
            supabase
              .from("websites")
              .select("domain, clients!inner(id, name, status)")
              .ilike("domain", `%${bareDomain}%`)
              .limit(15),
            (w: { clients: ClientRow }) => w.clients,
            "website_url"
          ),
          runMatch(
            supabase
              .from("maintenance_plans")
              .select("project_url, clients!inner(id, name, status)")
              .ilike("project_url", `%${bareDomain}%`)
              .limit(15),
            (p: { clients: ClientRow }) => p.clients,
            "project_url"
          )
        );
      }

      if (emailDomain) {
        // One query covers both a direct email lookup and "client
        // colleagues" — anyone else at the same @company-domain — since
        // staff commonly search by a colleague's address rather than the
        // POC's own.
        queries.push(
          runMatch(
            supabase
              .from("contacts")
              .select("email, clients!inner(id, name, status)")
              .ilike("email", `%@${emailDomain}%`)
              .limit(20),
            (c: { clients: ClientRow }) => c.clients,
            "contact_email_or_colleague"
          )
        );
      } else if (rawQuery.includes("@")) {
        queries.push(
          runMatch(
            supabase
              .from("contacts")
              .select("email, clients!inner(id, name, status)")
              .ilike("email", `%${rawQuery}%`)
              .limit(15),
            (c: { clients: ClientRow }) => c.clients,
            "contact_email"
          )
        );
      }

      await Promise.all(queries);
      return { matches: Array.from(seen.values()) };
    }

    case "client_360": {
      const clientId = String(args.clientId ?? "");
      if (!clientId) return { error: "clientId is required" };
      const result = await getClient360(supabase, clientId);
      return result ?? { error: "Client not found" };
    }

    case "knowledge_search": {
      const query = String(args.query ?? "").trim();
      if (!query) return { documents: [] };

      // Two plain ilike queries instead of .or(`title.ilike.%${query}%,...`) —
      // that raw-string filter syntax would let a query containing a comma or
      // parenthesis change the filter's meaning, not just its match set.
      const [{ data: byTitle }, { data: byContent }] = await Promise.all([
        supabase
          .from("knowledge_documents")
          .select("id, doc_type, title, content, tags")
          .ilike("title", `%${query}%`)
          .limit(5),
        supabase
          .from("knowledge_documents")
          .select("id, doc_type, title, content, tags")
          .ilike("content", `%${query}%`)
          .limit(5),
      ]);

      const seen = new Map<string, unknown>();
      for (const d of [...(byTitle ?? []), ...(byContent ?? [])]) {
        seen.set((d as { id: string }).id, d);
      }
      return { documents: Array.from(seen.values()) };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}
