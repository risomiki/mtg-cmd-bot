-- 017_simulator.sql (for MTG-Vault Supabase)
-- MtgCmdBot クラウド実行ジョブ管理 & Bot 性格プロファイル & 非公開アーティファクトバケット
--
-- 設計メモ:
--   - public リポジトリの GitHub Actions には SUPABASE_SERVICE_ROLE_KEY を Secret として渡し、
--     ワーカーが sim_jobs / sim-artifacts を更新します。
--   - 一般ユーザーには「自分のジョブの閲覧・削除（完了済）」のみ許可し、
--     ジョブ作成（INSERT）は当面 public.app_admins（管理者 email）限定にしています。
--     将来全ユーザー開放する際は sim_jobs_insert_admin ポリシーの app_admins 条件を外してください。

-- 1. Bot 性格プロファイル（ユーザー個別 or デフォルト共有）
create table if not exists public.sim_bot_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade, -- null = システム標準プリセット
  profile_key text not null,                                  -- 例: 'cautious', 'hunter', 'avenger', 'calm', 'chaotic'
  name text not null,
  description text not null default '',
  weights jsonb not null default '{}'::jsonb,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sim_bot_profiles_key_chk check (profile_key ~ '^[a-z0-9_-]{1,32}$')
);

create unique index if not exists idx_sim_bot_profiles_system_key
  on public.sim_bot_profiles (profile_key)
  where user_id is null;

create unique index if not exists idx_sim_bot_profiles_user_key
  on public.sim_bot_profiles (user_id, profile_key)
  where user_id is not null;

create index if not exists idx_sim_bot_profiles_user_id
  on public.sim_bot_profiles (user_id);

-- 2. シミュレーション実行ジョブキュー
create table if not exists public.sim_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  config_json jsonb not null,
  progress_done integer not null default 0 check (progress_done >= 0),
  progress_total integer not null default 1 check (progress_total >= 1),
  summary_json jsonb,
  report_path text,
  replay_paths text[] not null default '{}',
  error_message text,
  gh_run_id bigint,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sim_jobs_progress_bounds_chk check (progress_done <= progress_total)
);

-- RLS & 一覧取得用インデックス
create index if not exists idx_sim_jobs_user_created
  on public.sim_jobs (user_id, created_at desc);

create index if not exists idx_sim_jobs_active_status
  on public.sim_jobs (status, created_at asc)
  where status in ('queued', 'running');

-- 3. updated_at 自動更新トリガー
create or replace function public.set_sim_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_sim_bot_profiles_updated_at on public.sim_bot_profiles;
create trigger trg_sim_bot_profiles_updated_at
  before update on public.sim_bot_profiles
  for each row execute function public.set_sim_updated_at();

drop trigger if exists trg_sim_jobs_updated_at on public.sim_jobs;
create trigger trg_sim_jobs_updated_at
  before update on public.sim_jobs
  for each row execute function public.set_sim_updated_at();

-- 4. Row Level Security (RLS)
--    ※ (select auth.uid()) / (select auth.jwt()) でラップして行ごとの再評価を防止
alter table public.sim_bot_profiles enable row level security;
alter table public.sim_jobs enable row level security;

drop policy if exists sim_bot_profiles_select on public.sim_bot_profiles;
create policy sim_bot_profiles_select
  on public.sim_bot_profiles
  for select
  to authenticated
  using (user_id is null or (select auth.uid()) = user_id);

drop policy if exists sim_bot_profiles_insert_own on public.sim_bot_profiles;
create policy sim_bot_profiles_insert_own
  on public.sim_bot_profiles
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists sim_bot_profiles_update_own on public.sim_bot_profiles;
create policy sim_bot_profiles_update_own
  on public.sim_bot_profiles
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists sim_bot_profiles_delete_own on public.sim_bot_profiles;
create policy sim_bot_profiles_delete_own
  on public.sim_bot_profiles
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists sim_jobs_select_own on public.sim_jobs;
create policy sim_jobs_select_own
  on public.sim_jobs
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists sim_jobs_insert_admin on public.sim_jobs;
create policy sim_jobs_insert_admin
  on public.sim_jobs
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and status = 'queued'
    and progress_done = 0
    and exists (
      select 1
      from public.app_admins a
      where lower(a.email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
    )
  );

drop policy if exists sim_jobs_delete_own on public.sim_jobs;
create policy sim_jobs_delete_own
  on public.sim_jobs
  for delete
  to authenticated
  using (
    (select auth.uid()) = user_id
    and status in ('completed', 'failed', 'cancelled')
  );

-- UPDATE は GitHub Actions ワーカー（service_role）とサーバーAPIのみ許可

-- 明示的な最小権限 GRANT（デフォルト権限が絞られた環境向け）
grant select, insert, update, delete on public.sim_bot_profiles to authenticated;
grant select, insert, update, delete on public.sim_bot_profiles to service_role;
grant select, insert, delete on public.sim_jobs to authenticated;
grant select, insert, update, delete on public.sim_jobs to service_role;

-- 5. 非公開 Storage バケット（sim-artifacts）
--    格納パス規約: <user_id>/<job_id>/reports/*  および  <user_id>/<job_id>/replays/*
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'sim-artifacts',
  'sim-artifacts',
  false,
  52428800, -- 50 MB / file
  array['application/json', 'text/markdown', 'text/plain']
)
on conflict (id) do nothing;

drop policy if exists sim_artifacts_select_own on storage.objects;
create policy sim_artifacts_select_own
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'sim-artifacts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists sim_artifacts_delete_own on storage.objects;
create policy sim_artifacts_delete_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'sim-artifacts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
