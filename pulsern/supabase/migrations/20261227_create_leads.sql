-- Free-test lead capture. Run in the Supabase SQL editor if this
-- migration has not been applied yet.
-- Admin reads are gated by public.reviewers, created in 001_init.sql.
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  source text not null default 'free_nclex_practice_test',
  score integer,
  total integer,
  missed_categories text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists leads_created_at_idx on public.leads (created_at desc);

alter table public.leads enable row level security;

-- No public read/write policies: access only via server-side SUPABASE_SERVICE_ROLE_KEY.
