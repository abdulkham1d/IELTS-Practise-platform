-- Reading Room — Multi-User Supabase Schema with Row-Level Security (RLS)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run.

-- 1. User profiles (auto-created on sign-up)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  role text not null default 'student' check (role in ('student', 'admin')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Profiles are viewable by signed-in users"
  on public.profiles for select to authenticated using (true);

create policy "Users can update own profile"
  on public.profiles for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 2. Reading tests (private OR shared in Public Library)
create table if not exists public.tests (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_name text not null default '',
  is_public boolean not null default false,
  title text not null,
  data jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.tests enable row level security;

create policy "Anyone can view public tests or own private tests"
  on public.tests for select
  using (is_public = true or auth.uid() = owner_id);

create policy "Signed-in users can insert own tests"
  on public.tests for insert
  with check (auth.uid() = owner_id);

create policy "Owners can update own tests"
  on public.tests for update
  using (auth.uid() = owner_id);

create policy "Owners can delete own tests"
  on public.tests for delete
  using (auth.uid() = owner_id);

-- 3. Private per-user stores: attempts, vocab, marks (highlights/notes), mistakes
create table if not exists public.user_items (
  user_id uuid not null references auth.users(id) on delete cascade,
  store text not null check (store in ('attempts', 'vocab', 'marks', 'mistakes')),
  item_id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, store, item_id)
);

alter table public.user_items enable row level security;

create policy "Users manage only their own items"
  on public.user_items for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists idx_tests_public on public.tests (is_public, created_at desc);
create index if not exists idx_user_items_lookup on public.user_items (user_id, store);
