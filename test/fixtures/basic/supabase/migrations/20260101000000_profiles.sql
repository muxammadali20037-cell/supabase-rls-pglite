-- Typical output of `supabase db diff`: some extensions exist only on hosted Supabase.
create extension if not exists "uuid-ossp" with schema "extensions";
create extension if not exists "pg_graphql" with schema "graphql";
comment on extension "pg_graphql" is 'pg_graphql: GraphQL support';
create extension if not exists pg_net;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text,
  is_admin boolean not null default false
);
alter table public.profiles enable row level security;

create policy "profiles are public" on public.profiles
  for select using (true);
create policy "users update own profile" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, username) values (new.id, new.raw_user_meta_data ->> 'username');
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
