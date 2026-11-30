-- Run once in Supabase → SQL Editor. The app adds voices, history.html lists and deletes them.
create table voices (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  name text not null default '' check (length(name) <= 200),
  text text not null check (length(text) <= 200000)
);

alter table voices enable row level security;
-- open to anyone with the anon key (no login, by choice); drop these and add auth to lock it down
create policy "read" on voices for select using (true);
create policy "add" on voices for insert with check (true);
create policy "delete" on voices for delete using (true);
