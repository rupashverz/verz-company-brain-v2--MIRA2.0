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
      "Search for Verz clients by name or by a domain/URL associated with their website. Returns id, name and status for each match. Use this first when the question names a client but you don't have their id yet.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Client name, company name, or domain (e.g. 'ABC', 'abc.com').",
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
          description: "The client's Supabase id (uuid) or Laravel client id, from search_clients.",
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
      const query = String(args.query ?? "").trim();
      if (!query) return { matches: [] };

      const [{ data: byName }, { data: byWebsite }] = await Promise.all([
        supabase.from("clients").select("id, name, status").ilike("name", `%${query}%`).limit(10),
        supabase
          .from("websites")
          .select("client_id, primary_url, clients!inner(id, name, status)")
          .ilike("primary_url", `%${query}%`)
          .limit(10),
      ]);

      const seen = new Map<string, { id: string; name: string; status: string }>();
      for (const c of byName ?? []) seen.set(c.id, c);
      for (const w of (byWebsite ?? []) as unknown as Array<{
        clients: { id: string; name: string; status: string };
      }>) {
        if (w.clients) seen.set(w.clients.id, w.clients);
      }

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
