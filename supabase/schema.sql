-- TOC — schema do catálogo musical no Supabase.
-- Correr uma vez no SQL Editor do projeto.

create schema if not exists extensions;

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;

create table if not exists public.tracks (
  id text primary key,
  title text not null default '',
  artist text not null default '',
  album text not null default '',
  duration integer not null default 0,
  cover text not null default '',
  audio_path text not null,
  tags text[] not null default '{}',
  created_at timestamptz not null default now()
);

alter table public.tracks enable row level security;

drop policy if exists "tracks read public" on public.tracks;
create policy "tracks read public"
  on public.tracks for select
  using (true);

grant select on public.tracks to anon, authenticated;

create index if not exists tracks_artist_title_idx on public.tracks (artist, title);
create index if not exists tracks_title_trgm_idx on public.tracks using gin (title gin_trgm_ops);
create index if not exists tracks_artist_trgm_idx on public.tracks using gin (artist gin_trgm_ops);
create index if not exists tracks_album_trgm_idx on public.tracks using gin (album gin_trgm_ops);

-- Busca por várias palavras (AND), sem sensibilidade a acentos/ maiúsculas.
create or replace function public.search_tracks(q text, max_rows integer default 40)
returns setof public.tracks
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with terms as (
    select distinct w
    from unnest(string_to_array(lower(unaccent(coalesce(q, ''))), ' ')) as w
    where length(w) > 1
  )
  select t.*
  from public.tracks t
  where not exists (
    select 1
    from terms
    where lower(unaccent(coalesce(t.title, ''))) not like '%' || terms.w || '%'
      and lower(unaccent(coalesce(t.artist, ''))) not like '%' || terms.w || '%'
      and lower(unaccent(coalesce(t.album, ''))) not like '%' || terms.w || '%'
  )
  order by t.artist asc, t.title asc
  limit greatest(1, least(coalesce(max_rows, 40), 200));
$$;

grant execute on function public.search_tracks(text, integer) to anon, authenticated;

-- Bucket público para os MP3 (o script de importação também o cria).
insert into storage.buckets (id, name, public)
values ('toc-audio', 'toc-audio', true)
on conflict (id) do update set public = true;

drop policy if exists "toc audio public read" on storage.objects;
create policy "toc audio public read"
  on storage.objects for select
  using (bucket_id = 'toc-audio');
