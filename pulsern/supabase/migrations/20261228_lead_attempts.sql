-- Durable rate-limit log for the public lead endpoint.
-- Serverless instances do not share memory, so attempt counts live here.
create table if not exists public.lead_attempts (
  id uuid primary key default gen_random_uuid(),
  ip_hash text not null,
  email text not null,
  created_at timestamptz not null default now()
);

create index if not exists lead_attempts_ip_created_idx
  on public.lead_attempts (ip_hash, created_at desc);
create index if not exists lead_attempts_email_created_idx
  on public.lead_attempts (email, created_at desc);

alter table public.lead_attempts enable row level security;

-- No public read/write policies: access only via server-side SUPABASE_SERVICE_ROLE_KEY.
