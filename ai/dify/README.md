# Dify app template

`apps/maintenance-brain-agent.yml` is a **starting template**, not a
guaranteed-importable file. Dify's DSL (the YAML format behind
Settings → Import/Export DSL) has changed across Dify versions, and this
template was written from Dify's documented app-config structure rather
than exported from a running instance — verify it before relying on it:

1. In your self-hosted Dify, create a blank **Agent** app by hand (a couple
   of minutes), configure one tool, and use **Export DSL** on it.
2. Diff that export against this template. Match this file's structure
   (key names, nesting, `agent_mode` shape) to whatever your Dify version
   actually produced, then re-apply the Maintenance Brain–specific content
   (prompt, tools, suggested questions) from this template.
3. Import the corrected file via **Import DSL**.

This two-step "export a blank app, then diff" approach is deliberate —
it's the reliable way to get a schema-correct DSL file without guessing at
a fast-moving format.

## What this template sets up

An **agent-chat** app (Dify's mode for a single conversational agent with
tool-calling, as opposed to the visual workflow/"advanced-chat" builder)
with:

- A system prompt scoped to internal Verz employees, not clients.
- A `client_360` API tool pointed at
  `apps/web/app/api/brain/client/[id]/route.ts` — set `BRAIN_API_BASE_URL`
  in Dify's environment/tool config to your deployed Company Brain API.
- A `knowledge_search` dataset tool — create a Dify Knowledge Base, import
  your SOPs/FAQs (or point it at the `knowledge_documents` table via a
  sync job later), and replace `REPLACE_WITH_DIFY_KNOWLEDGE_BASE_ID`.

## Model routing note

This app pins one model (`claude-sonnet` in the template) for its own
reasoning. The cheap/medium/strong routing from the roadmap's AI model
strategy is achieved by building **separate Dify apps per tier** — e.g. a
cheap-tier ticket classifier app — and calling them from here as tools,
not by trying to make one app dynamically switch models per request. Build
the cheap classifier app once Phase 5 (Freshdesk AI Assistant) starts;
Phase 1–2 only needs this one agent.
