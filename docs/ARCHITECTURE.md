# Architecture

> **THE COMPONENT MAP, REQUEST FLOW AND TOPOLOGY THAT USED TO BE HERE ARE
> SUPERSEDED (2026-08-21).** This file was written on 2026-08-14 and never
> touched again — `git log` shows one commit, "Phase 1 scaffold: initial
> commit" — while the architecture went through a full review, a two-lane
> split, a reasoner decision and the retirement of n8n. It described **Dify as
> the AI reasoning component and n8n as the automation layer**, and both of
> those are now wrong: the reasoner runs **in our own process**
> (`lib/brain/reasoner.ts`), Dify is deferred to a task-lane trigger, and n8n
> is **retired** in favour of GitHub Actions (ROADMAP §3.4).
>
> **Where the current picture lives:**
>
> | You want | Read |
> |---|---|
> | The system on one page | `docs/ARCHITECTURE_DECISION.md` §4.0, or **`/admin/architecture`** in the console |
> | Why it is shaped that way | `docs/ARCHITECTURE_DECISION.md` in full |
> | What is being built and when | `docs/ROADMAP.md` §16, or **`/admin/roadmap`** |
>
> **The rule below is NOT superseded.** It is the one thing in this file that
> survived every change, it is quoted in CLAUDE.md, and it is the reason the
> component swaps above were cheap. Keeping the file for it, rather than
> deleting it, is the same convention as the superseded SLA document in the
> knowledge base: marked, not removed, so nobody re-derives it.

## The one rule that matters most

Never wire two tools directly to each other. Every integration routes
through the Company Brain's own API and data layer:

```
                         COMPANY BRAIN
                              │
              ┌───────────────┼───────────────┐
              │               │               │
          reasoner        orchestrator     Supabase
        (in-process)      (Dify, later)
              │               │               │
              └───────────────┼───────────────┘
                              │
       ┌──────────────────────┼──────────────────────┐
       │                      │                      │
    Freshdesk              Laravel                  Lark
```

Concretely: Lark's webhook does not call a model directly and format its own
prompt — it calls `apps/web/app/api/brain/ask`, which owns identity, capability
checks, redaction and the tool loop. Freshdesk's automation rule does not call
anything AI-shaped — it calls
`apps/web/app/api/integrations/freshdesk/webhook`, which syncs the ticket into
Supabase and stops there.

**This is what made every later change cheap, and it has now been tested four
times rather than assumed:** n8n was retired, the reasoner moved from a Dify
dependency to an in-process library, Dify moved from "the brain" to a
task-lane orchestrator behind a trigger, and MIRA was rebuilt as a second Lark
app for v2. **Not one of those required a configuration change in Freshdesk,
Laravel or Lark.** The diagram above changed; the systems either side of it did
not.

*(The original diagram named Dify and n8n in those two boxes. They have been
replaced with the roles rather than the products, because naming the product
is what made this file go stale — the roles have been stable since day one and
the products have not.)*
