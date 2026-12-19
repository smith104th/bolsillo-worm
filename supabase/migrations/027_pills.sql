-- Dec 19 (Manu asked): a pill pad in Feed, with push reminders. Same block as in schema.sql.
-- No plan is seeded: the meds are set up in the app (wh_pill_plan), so they never live in this public repo.
-- ── pill pad (Dec 19) ───────────────────────────────────────
-- Vio's medication, popped from a pill pad in Feed and fed to the worm. A plan lists each med
-- and its times of day in the plan's time zone; every time opens a window of ±window_min around
-- it. Taking a dose inside the window counts as on time. A cron job (pg_cron + pg_net, see the
-- migration 027) calls the nudge function every 5 minutes, which pushes a reminder when a window
-- opens and a last call 15 minutes before it closes, unless the dose is already taken.
create table if not exists public.pill_plans (
  hole_id    uuid not null references public.holes(id) on delete cascade,
  slot       smallint not null check (slot in (0, 1)),
  meds       jsonb not null default '[]',   -- [{key, name, note, color, times: ["HH:MM"], until?: "YYYY-MM-DD"}]
  tz         text not null default 'America/Argentina/Buenos_Aires',
  window_min int not null default 30,
  starts_at  timestamptz not null default now(),
  primary key (hole_id, slot)
);
revoke all on public.pill_plans from public, anon, authenticated;

create table if not exists public.pill_doses (
  hole_id  uuid not null references public.holes(id) on delete cascade,
  slot     smallint not null check (slot in (0, 1)),
  med      text not null,
  due      timestamptz not null,
  taken_at timestamptz not null default now(),
  on_time  boolean not null,
  primary key (hole_id, slot, med, due)
);
revoke all on public.pill_doses from public, anon, authenticated;

create table if not exists private.pill_sent (
  hole_id uuid not null, slot smallint not null, med text not null, due timestamptz not null, stage text not null,
  sent_at timestamptz not null default now(),
  primary key (hole_id, slot, med, due, stage)
);
revoke all on private.pill_sent from public, anon, authenticated;

-- the key the cron job sends to the nudge function; never leaves the database
create table if not exists private.cron_key (
  id  int primary key default 1 check (id = 1),
  key text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
);
revoke all on private.cron_key from public, anon, authenticated;
insert into private.cron_key (id) values (1) on conflict do nothing;

-- every dose time of every plan from p_from to p_to (by due time), with its window
create or replace function private.pill_slots(p_from timestamptz, p_to timestamptz)
returns table (hole_id uuid, slot smallint, med text, name text, note text, color text, due timestamptz, opens timestamptz, closes timestamptz, tz text)
language sql stable set search_path = public as $$
  select * from (
    select p.hole_id, p.slot, m->>'key' as med, m->>'name' as name, m->>'note' as note, m->>'color' as color,
           ((d.d::date + (t #>> '{}')::time) at time zone p.tz) as due,
           ((d.d::date + (t #>> '{}')::time) at time zone p.tz) - make_interval(mins => p.window_min) as opens,
           ((d.d::date + (t #>> '{}')::time) at time zone p.tz) + make_interval(mins => p.window_min) as closes,
           p.tz
      from public.pill_plans p
      cross join lateral jsonb_array_elements(p.meds) m
      cross join lateral jsonb_array_elements(m->'times') t
      cross join lateral generate_series(((p_from at time zone p.tz)::date - 1)::timestamp, ((p_to at time zone p.tz)::date + 1)::timestamp, interval '1 day') d(d)
     where m->>'until' is null or d.d::date <= (m->>'until')::date
  ) s
  where s.due >= p_from and s.due < p_to
    and s.closes > (select starts_at from public.pill_plans p2 where p2.hole_id = s.hole_id and p2.slot = s.slot)
$$;
revoke execute on function private.pill_slots(timestamptz, timestamptz) from public, anon, authenticated;

-- one person's pad: the pad's day runs 04:00 to 04:00 local, so the 2 am dose ends the day
create or replace function private.pill_pad(p_hole uuid, p_slot smallint) returns jsonb
language plpgsql stable set search_path = public as $$
declare p pill_plans; v_start timestamptz; v_streak int := 0; r record;
begin
  select * into p from pill_plans where hole_id = p_hole and slot = p_slot;
  if not found then return null; end if;
  v_start := (((now() - interval '4 hours') at time zone p.tz)::date + time '04:00') at time zone p.tz;
  -- on time in a row, newest first, over every window that has closed or been taken
  for r in
    select s.closes, d.on_time from private.pill_slots(p.starts_at - interval '1 day', now() + interval '1 day') s
      left join pill_doses d on d.hole_id = s.hole_id and d.slot = s.slot and d.med = s.med and d.due = s.due
     where s.hole_id = p_hole and s.slot = p_slot and (s.closes < now() or d.taken_at is not null)
     order by s.due desc, s.med
  loop
    exit when not coalesce(r.on_time, false);
    v_streak := v_streak + 1;
  end loop;
  return jsonb_build_object(
    'tz', p.tz, 'meds', p.meds, 'window_min', p.window_min, 'day_start', v_start, 'now', now(),
    'streak', v_streak,
    'stars', (select count(*) from pill_doses where hole_id = p_hole and slot = p_slot and on_time),
    'doses', coalesce((select jsonb_agg(jsonb_build_object('med', s.med, 'name', s.name, 'note', s.note, 'color', s.color,
                'due', s.due, 'opens', s.opens, 'closes', s.closes, 'taken_at', d.taken_at, 'on_time', d.on_time) order by s.due, s.med)
              from private.pill_slots(v_start, v_start + interval '24 hours') s
              left join pill_doses d on d.hole_id = s.hole_id and d.slot = s.slot and d.med = s.med and d.due = s.due
             where s.hole_id = p_hole and s.slot = p_slot), '[]')
  );
end $$;
revoke execute on function private.pill_pad(uuid, smallint) from public, anon, authenticated;

-- your pad and theirs (null when there's no plan)
create or replace function public.wh_pills() returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  return jsonb_build_object('mine', private.pill_pad(m.hole_id, m.slot), 'theirs', private.pill_pad(m.hole_id, (1 - m.slot)::smallint));
end $$;

-- pop one: only once its window has opened, and up to 6 hours after it was due (late still counts, without the star)
create or replace function public.wh_pill_take(p_med text, p_due timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; s record; v_on boolean;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  select * into s from private.pill_slots(p_due - interval '1 minute', p_due + interval '1 minute') x
   where x.hole_id = m.hole_id and x.slot = m.slot and x.med = p_med and x.due = p_due;
  if not found then raise exception 'no_such_dose'; end if;
  if now() < s.opens then raise exception 'not_yet'; end if;
  if now() > s.due + interval '6 hours' then raise exception 'too_late'; end if;
  v_on := now() <= s.closes;
  insert into pill_doses (hole_id, slot, med, due, on_time) values (m.hole_id, m.slot, p_med, p_due, v_on)
  on conflict do nothing;
  return private.pill_pad(m.hole_id, m.slot);
end $$;

-- the phone says which time zone it's in, so the times follow her when she flies
create or replace function public.wh_pill_tz(p_tz text) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_tz'; end if;
  update pill_plans set tz = p_tz where hole_id = m.hole_id and slot = m.slot and tz <> p_tz;
end $$;

revoke execute on function public.wh_pills(), public.wh_pill_take(text, timestamptz), public.wh_pill_tz(text) from public, anon, authenticated;
grant execute on function public.wh_pills(), public.wh_pill_take(text, timestamptz), public.wh_pill_tz(text) to authenticated;

-- set up (or change, or clear with []) the pad for you or for your partner, from the app; the meds
-- never live in the repo. p_tz = the phone's zone (the taker's phone corrects it on open).
create or replace function public.wh_pill_plan(p_slot smallint, p_meds jsonb, p_tz text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; v_meds jsonb := '[]'; e jsonb; t jsonb; v_key text; n int := 0;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  if p_slot not in (0, 1) then raise exception 'bad_slot'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_tz'; end if;
  if jsonb_typeof(p_meds) <> 'array' or jsonb_array_length(p_meds) > 10 then raise exception 'bad_meds'; end if;
  for e in select * from jsonb_array_elements(p_meds) loop
    n := n + 1;
    if char_length(coalesce(e->>'name', '')) not between 1 and 40 or char_length(coalesce(e->>'note', '')) > 80
       or jsonb_typeof(e->'times') <> 'array' or jsonb_array_length(e->'times') not between 1 and 8 then raise exception 'bad_meds'; end if;
    for t in select * from jsonb_array_elements(e->'times') loop
      if jsonb_typeof(t) <> 'string' or (t #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'bad_time'; end if;
    end loop;
    v_key := coalesce(nullif(e->>'key', ''), 'm' || n);
    v_meds := v_meds || jsonb_build_array(jsonb_build_object('key', left(v_key, 40), 'name', e->>'name', 'note', nullif(e->>'note', ''),
      'color', case when coalesce(e->>'color', '') ~ '^#[0-9A-Fa-f]{6}$' then e->>'color' else '#F6E27A' end, 'times', e->'times')
      || case when e->>'until' ~ '^\d{4}-\d{2}-\d{2}$' then jsonb_build_object('until', e->>'until') else '{}'::jsonb end);
  end loop;
  if jsonb_array_length(v_meds) = 0 then
    delete from pill_plans where hole_id = m.hole_id and slot = p_slot;
  else
    insert into pill_plans (hole_id, slot, meds, tz) values (m.hole_id, p_slot, v_meds, p_tz)
    on conflict (hole_id, slot) do update set meds = excluded.meds;
  end if;
  return jsonb_build_object('mine', private.pill_pad(m.hole_id, m.slot), 'theirs', private.pill_pad(m.hole_id, (1 - m.slot)::smallint));
end $$;
revoke execute on function public.wh_pill_plan(smallint, jsonb, text) from public, anon, authenticated;
grant execute on function public.wh_pill_plan(smallint, jsonb, text) to authenticated;

-- for the cron tick: the reminders due now, each marked sent so it goes out once
create or replace function private.pill_reminders() returns table (hole_id uuid, slot smallint, med text, name text, note text, due timestamptz, closes timestamptz, tz text, stage text)
language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  return query
  with c as (
    select s.*, case when now() >= s.opens and now() < s.due + interval '15 minutes' then 'open'
                     when now() >= s.due + interval '15 minutes' and now() < s.closes then 'last' end as stage
      from private.pill_slots(now() - interval '3 hours', now() + interval '3 hours') s
     where not exists (select 1 from pill_doses d where d.hole_id = s.hole_id and d.slot = s.slot and d.med = s.med and d.due = s.due)
  ), ins as (
    insert into private.pill_sent (hole_id, slot, med, due, stage)
    select c.hole_id, c.slot, c.med, c.due, c.stage from c where c.stage is not null
    on conflict do nothing
    returning pill_sent.hole_id, pill_sent.slot, pill_sent.med, pill_sent.due, pill_sent.stage
  )
  select c.hole_id, c.slot, c.med, c.name, c.note, c.due, c.closes, c.tz, c.stage
    from ins join c on c.hole_id = ins.hole_id and c.slot = ins.slot and c.med = ins.med and c.due = ins.due and c.stage = ins.stage;
  delete from private.pill_sent where sent_at < now() - interval '14 days';
end $$;
revoke execute on function private.pill_reminders() from public, anon, authenticated;

-- the cron job itself, only where pg_cron exists (the live project; not the PGlite test)
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron with schema pg_catalog;
    create extension if not exists pg_net with schema extensions;
    perform cron.schedule('pill-reminders', '*/5 * * * *', $c$
      select net.http_post(
        url := 'https://kgoxwpmefkpmmlsgyyau.supabase.co/functions/v1/nudge',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', (select key from private.cron_key where id = 1)),
        body := '{"kind":"pills-tick"}'::jsonb)
    $c$);
  end if;
end $$;
