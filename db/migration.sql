-- Runners Filadélfia: tabelas. Só o servidor (service role) acessa; anon e authenticated não têm acesso.
create table if not exists public.athletes (
  id bigint primary key,                       -- id do atleta no Strava
  name text not null,
  photo_url text,
  status text not null default 'pending' check (status in ('pending','active','inactive','deauthorized')),
  access_token text,
  refresh_token text,
  expires_at bigint,
  scope text,
  baseline_last_run date,                      -- última corrida antes do início do grupo (base para "começou/voltou")
  last_sync timestamptz,
  joined_at timestamptz not null default now()
);

create table if not exists public.activities (
  id bigint primary key,                       -- id da atividade no Strava
  athlete_id bigint not null references public.athletes(id) on delete cascade,
  name text,
  sport_type text,
  start_date timestamptz,
  start_local timestamp not null,              -- horário local da corrida
  distance_m numeric not null,
  moving_s integer not null,
  elapsed_s integer,
  elev_m numeric,
  best_efforts jsonb,                          -- {"1k":seg,"5k":seg,...}
  details_fetched boolean not null default false,
  valid boolean not null default true,
  invalid_reason text,
  created_at timestamptz not null default now()
);
create index if not exists activities_athlete_start_idx on public.activities (athlete_id, start_local);
create index if not exists activities_pending_details_idx on public.activities (details_fetched) where details_fetched = false;

create table if not exists public.settings (
  key text primary key,
  value jsonb not null
);
insert into public.settings (key, value) values ('group_start', '"2026-12-01"'), ('meta_km', '600')
on conflict (key) do nothing;
