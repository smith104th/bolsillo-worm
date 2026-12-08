-- Worman (Dec 8, Manu): the garden board game. Same as the Worman block in schema.sql.

-- ── Worman (Dec 8): a garden board game for the two of you, plus bots ─────────────────────────
-- One row per game. The whole game is one JSON state (src/worman/rules.js); the phones run the
-- rules and save each move here. version goes up by one per save, so two phones (or a phone and a
-- bot running on the other phone) can't overwrite each other: a save with an old version is turned
-- down and the phone reloads. One live game per pocket at a time. No direct access, only the RPCs.
create table if not exists public.wm_games (
  id          bigint generated always as identity primary key,
  hole_id     uuid not null references public.holes(id) on delete cascade,
  state       jsonb not null,
  version     int not null default 1,
  live        boolean not null default true,
  winner      text,
  started_by  smallint,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists wm_games_one_live on public.wm_games (hole_id) where live;
create index if not exists wm_games_hole on public.wm_games (hole_id, created_at desc);
alter table public.wm_games enable row level security;
revoke all on public.wm_games from public, anon, authenticated;

create or replace function public.wh_wm_row(g public.wm_games, p_state boolean) returns jsonb
language sql immutable set search_path = public as $$
  select case when g.id is null then null else jsonb_build_object(
    'id', g.id, 'version', g.version, 'live', g.live, 'winner', g.winner, 'started_by', g.started_by,
    'created_at', g.created_at, 'updated_at', g.updated_at,
    'state', case when p_state then g.state else null end,
    'players', (select coalesce(jsonb_agg(jsonb_build_object('id', p->>'id', 'name', p->>'name', 'bot', p->'bot', 'blooms', p->'blooms')), '[]')
                from jsonb_array_elements(g.state->'players') p)) end $$;

-- The live game (with its state), the last 60 finished ones (without), newest first, and the
-- last one to finish (with).
create or replace function public.wh_wm_state() returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; g wm_games;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  select * into g from wm_games where hole_id = m.hole_id and live;
  return jsonb_build_object(
    'game', wh_wm_row(g, true),
    'past', coalesce((select jsonb_agg(wh_wm_row(x, false) order by x.created_at desc)
                      from (select * from wm_games where hole_id = m.hole_id and not live order by created_at desc limit 60) x), '[]'),
    -- the last game to finish, whole, so a phone that was watching can show how it ended
    'last', (select wh_wm_row(x, true) from wm_games x where x.hole_id = m.hole_id and not x.live order by x.updated_at desc limit 1));
end $$;

-- A new game. Turned down (live_game) while one is going, unless p_replace ends that one first.
create or replace function public.wh_wm_new(p_state jsonb, p_replace boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; g wm_games;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  if jsonb_typeof(p_state) is distinct from 'object' or jsonb_typeof(p_state->'players') is distinct from 'array' then raise exception 'bad_state'; end if;
  if octet_length(p_state::text) > 200000 then raise exception 'too_big'; end if;
  perform 1 from wm_games where hole_id = m.hole_id and live for update;
  if found then
    if not p_replace then raise exception 'live_game'; end if;
    update wm_games set live = false, updated_at = now() where hole_id = m.hole_id and live;
  end if;
  insert into wm_games (hole_id, state, started_by) values (m.hole_id, p_state, m.slot) returning * into g;
  return wh_wm_row(g, true);
end $$;

-- Save a move: only onto the version the phone last saw. Returns { ok, game }; when ok is false
-- the game is the one on the server, for the phone to pick up. A state whose phase is 'over'
-- finishes the game (winner = the winning player's id); p_end finishes it without a winner.
create or replace function public.wh_wm_put(p_id bigint, p_version int, p_state jsonb, p_end boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; g wm_games; v_over boolean;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  select * into g from wm_games where id = p_id and hole_id = m.hole_id for update;
  if not found then raise exception 'no_game'; end if;
  if not g.live or g.version <> p_version then return jsonb_build_object('ok', false, 'game', wh_wm_row(g, true)); end if;
  if jsonb_typeof(p_state) is distinct from 'object' or jsonb_typeof(p_state->'players') is distinct from 'array' then raise exception 'bad_state'; end if;
  if octet_length(p_state::text) > 200000 then raise exception 'too_big'; end if;
  v_over := p_end or p_state->>'phase' = 'over';
  update wm_games set state = p_state, version = version + 1, live = not v_over, updated_at = now(),
         winner = case when v_over and p_state->>'winner' ~ '^\d+$' then p_state->'players'->((p_state->>'winner')::int)->>'id' else null end
   where id = g.id returning * into g;
  return jsonb_build_object('ok', true, 'game', wh_wm_row(g, true));
end $$;

revoke execute on function public.wh_wm_row(public.wm_games, boolean), public.wh_wm_state(), public.wh_wm_new(jsonb, boolean), public.wh_wm_put(bigint, int, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.wh_wm_state(), public.wh_wm_new(jsonb, boolean), public.wh_wm_put(bigint, int, jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';
