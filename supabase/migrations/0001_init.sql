-- Loopy: the phone page and the worker both sign in as the same person.
-- Every row belongs to that person, and nobody else can see or change it.

create table public.workers (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  last_seen timestamptz not null default now(),
  unique (owner, name),
  unique (id, owner)
);

-- Only names are stored. Folder paths stay on the worker's computer.
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  worker_id uuid not null,
  name text not null check (length(name) between 1 and 100),
  available boolean not null default true,
  unique (worker_id, name),
  unique (id, owner),
  foreign key (worker_id, owner) references public.workers (id, owner) on delete cascade
);

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'finished', 'stopped', 'failed')),
  stop_requested boolean not null default false,
  minutes integer not null default 60 check (minutes between 5 and 480),
  max_proofs integer not null default 20 check (max_proofs between 0 and 100),
  model text,
  files_total integer not null default 0,
  files_read integer not null default 0,
  problems jsonb not null default '[]',
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  heartbeat_at timestamptz,
  finished_at timestamptz,
  unique (id, owner),
  foreign key (project_id, owner) references public.projects (id, owner) on delete cascade
);
create unique index one_active_run_per_project on public.runs (project_id) where status in ('queued', 'running');
create index runs_newest on public.runs (owner, requested_at desc);

create table public.findings (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  run_id uuid not null,
  position integer not null check (position >= 0),
  status text not null check (status in ('waiting', 'proven', 'opinion', 'unproven')),
  kind text not null check (kind in ('bug', 'workaround')),
  severity text not null check (severity in ('high', 'medium', 'low')),
  file text not null,
  line integer,
  title text not null,
  why text not null default '',
  suggestion text,
  reason text,
  explanation text,
  test text,
  edits jsonb,
  evidence text,
  unique (run_id, position),
  foreign key (run_id, owner) references public.runs (id, owner) on delete cascade
);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%'),
  keys jsonb not null,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['workers', 'projects', 'runs', 'findings', 'push_subscriptions'] loop
    execute format('alter table public.%I enable row level security', t);
    -- Supabase's defaults include TRUNCATE, which ignores row security, so start from nothing.
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_only on public.%I for all to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()))', t);
  end loop;
end $$;

alter publication supabase_realtime add table public.workers, public.projects, public.runs, public.findings;
