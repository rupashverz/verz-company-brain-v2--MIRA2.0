-- Verz Company Brain — 0002: Ticket intelligence + knowledge/RAG
-- Tickets sync from Freshdesk; knowledge covers SOPs/FAQs/policies for RAG retrieval.

create extension if not exists vector;

create table if not exists tickets (
  id uuid primary key default gen_random_uuid(),
  freshdesk_ticket_id text unique not null,
  client_id uuid references clients(id) on delete set null,
  website_id uuid references websites(id) on delete set null,
  subject text not null,
  status text, -- open | pending | resolved | closed
  priority text,
  category text, -- AI-assigned classification, e.g. 'domain', 'ssl', 'bug', 'billing'
  requester_email text,
  assigned_agent_id uuid references employees(id),
  ai_summary text,
  ai_sentiment text, -- positive | neutral | negative | angry
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists idx_tickets_client on tickets(client_id);
create index if not exists idx_tickets_website on tickets(website_id);
create index if not exists idx_tickets_status on tickets(status);
create index if not exists idx_tickets_freshdesk_id on tickets(freshdesk_ticket_id);

create table if not exists ticket_notes (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references tickets(id) on delete cascade,
  author text, -- employee name/email or 'ai'
  is_ai_generated boolean not null default false,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_ticket_notes_ticket on ticket_notes(ticket_id);

-- Links a ticket to prior tickets judged similar (for "recurring issue" and
-- "similar ticket" lookups). similarity_score is cosine similarity 0..1.
create table if not exists ticket_similarities (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references tickets(id) on delete cascade,
  similar_ticket_id uuid not null references tickets(id) on delete cascade,
  similarity_score numeric(4,3),
  created_at timestamptz not null default now(),
  unique(ticket_id, similar_ticket_id)
);

create table if not exists incidents (
  id uuid primary key default gen_random_uuid(),
  website_id uuid references websites(id) on delete set null,
  title text not null,
  description text,
  severity text, -- low | medium | high | critical
  status text not null default 'open', -- open | monitoring | resolved
  detected_at timestamptz not null default now(),
  resolved_at timestamptz,
  related_ticket_ids uuid[],
  created_at timestamptz not null default now()
);
create index if not exists idx_incidents_website on incidents(website_id);

-- Knowledge base: SOPs, FAQs, policies, troubleshooting guides, comms templates.
-- embedding is populated by the Dify RAG pipeline (or an n8n embedding job)
-- using a 1536-dim model; adjust the dimension to match whichever embedding
-- model is chosen.
create table if not exists knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null, -- 'sop' | 'faq' | 'policy' | 'troubleshooting' | 'comms_template'
  title text not null,
  source text, -- 'lark_docs' | 'google_drive' | 'manual'
  source_url text,
  content text not null,
  tags text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references knowledge_documents(id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  embedding vector(1536),
  created_at timestamptz not null default now()
);
create index if not exists idx_knowledge_chunks_document on knowledge_chunks(document_id);
-- Approximate nearest-neighbour index for semantic search (tune lists to corpus size).
create index if not exists idx_knowledge_chunks_embedding on knowledge_chunks
  using ivfflat (embedding vector_cosine_ops) with (lists = 100);

do $$
declare t text;
begin
  foreach t in array array['tickets','knowledge_documents']
  loop
    execute format('drop trigger if exists trg_set_updated_at on %I;', t);
    execute format('create trigger trg_set_updated_at before update on %I
      for each row execute function set_updated_at();', t);
  end loop;
end $$;
