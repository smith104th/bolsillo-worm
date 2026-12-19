-- Dec 19 (Manu): times that follow when she actually takes them, and plans loaded from the private vault.
-- ── pill pad, dynamic times (Dec 19, Manu: "make it a little more dynamic") ─
-- A med can follow a rule instead of fixed times:
--   rule 'times'  : fixed times of day (times: ["HH:MM"]).
--   rule 'every'  : every every_h hours, counted from when a dose of its group was actually taken
--                   (first: "HH:MM" on the plan's first day until one has been). Meds in one group go together.
--   rule 'clear'  : once a day near target ("HH:MM"), kept gap_h hours (window included) clear of group `of`.
--   rule 'before' : once a day at target, or earlier so it lands gap_h hours before the day's first dose of `of`.
-- A once-a-day dose that's been taken keeps the time it was taken against.

-- a group's doses: the ones taken (their due, and when) and the ones coming, every p_every from the last one taken
create or replace function private.pill_cycle(p_hole uuid, p_slot smallint, p_keys text[], p_every interval, p_first time, p_tz text,
  p_starts timestamptz, p_from timestamptz, p_to timestamptz)
returns table (due timestamptz, at timestamptz)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
declare base timestamptz; n int;
begin
  select date_trunc('minute', max(d.taken_at)) into base from pill_doses d where d.hole_id = p_hole and d.slot = p_slot and d.med = any(p_keys);
  return query select d.due, min(d.taken_at) from pill_doses d
    where d.hole_id = p_hole and d.slot = p_slot and d.med = any(p_keys) and d.due >= p_from - p_every * 2 and d.due < p_to + p_every
    group by d.due;
  if base is null then
    base := ((p_starts at time zone p_tz)::date + p_first) at time zone p_tz;
    return query select base + k * p_every, base + k * p_every
      from generate_series(floor(extract(epoch from (p_from - p_every - base)) / extract(epoch from p_every))::int,
                           ceil(extract(epoch from (p_to + p_every - base)) / extract(epoch from p_every))::int) k;
  else
    n := greatest(1, ceil(extract(epoch from (p_to + p_every - base)) / extract(epoch from p_every))::int);
    return query select base + k * p_every, base + k * p_every from generate_series(1, n) k;
  end if;
end $$;
revoke execute on function private.pill_cycle(uuid, smallint, text[], interval, time, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

-- every dose time of every plan from p_from to p_to (by due time), with its window
create or replace function private.pill_slots(p_from timestamptz, p_to timestamptz)
returns table (hole_id uuid, slot smallint, med text, name text, note text, color text, due timestamptz, opens timestamptz, closes timestamptz, tz text)
language plpgsql stable set search_path = public as $$
#variable_conflict use_column
declare p pill_plans; m jsonb; g jsonb; w interval; gap interval; d0 date; d1 date; dd date; r text;
  ks text[]; cdue timestamptz[]; cat timestamptz[]; day0 timestamptz; tgt timestamptz; v timestamptz; prv timestamptz; nxt timestamptz; lo timestamptz; hi timestamptz;
begin
  for p in select * from pill_plans loop
    w := make_interval(mins => p.window_min);
    d0 := ((p_from - interval '1 day') at time zone p.tz)::date;
    d1 := ((p_to + interval '1 day') at time zone p.tz)::date;
    for m in select * from jsonb_array_elements(p.meds) loop
      r := coalesce(m->>'rule', 'times');
      if r = 'times' then
        return query select p.hole_id, p.slot, m->>'key', m->>'name', m->>'note', m->>'color', x.due, x.due - w, x.due + w, p.tz
          from (select ((dd2::date + (t #>> '{}')::time) at time zone p.tz) as due
                  from generate_series(d0::timestamp, d1::timestamp, interval '1 day') dd2, jsonb_array_elements(m->'times') t
                 where m->>'until' is null or dd2::date <= (m->>'until')::date) x
         where x.due >= p_from and x.due < p_to and x.due + w > p.starts_at;
      elsif r = 'every' then
        ks := array(select e->>'key' from jsonb_array_elements(p.meds) e where e->>'group' = m->>'group');
        return query select p.hole_id, p.slot, m->>'key', m->>'name', m->>'note', m->>'color', c.due, c.due - w, c.due + w, p.tz
          from private.pill_cycle(p.hole_id, p.slot, ks, make_interval(hours => (m->>'every_h')::int), (m->>'first')::time, p.tz, p.starts_at, p_from, p_to) c
         where c.due >= p_from and c.due < p_to and c.due + w > p.starts_at
           and (m->>'until' is null or (c.due at time zone p.tz)::date <= (m->>'until')::date);
      else
        -- 'clear' / 'before': one a day, placed around group `of`
        select e into g from jsonb_array_elements(p.meds) e where e->>'group' = m->>'of' limit 1;
        cdue := '{}'; cat := '{}';
        if g is not null then
          ks := array(select e->>'key' from jsonb_array_elements(p.meds) e where e->>'group' = m->>'of');
          select array_agg(c.due order by c.due), array_agg(c.at order by c.due) into cdue, cat
            from private.pill_cycle(p.hole_id, p.slot, ks, make_interval(hours => (g->>'every_h')::int), (g->>'first')::time, p.tz, p.starts_at,
                                    ((d0 - 1)::timestamp at time zone p.tz), ((d1 + 2)::timestamp at time zone p.tz)) c;
        end if;
        gap := make_interval(mins => (coalesce((m->>'gap_h')::numeric, 2) * 60)::int) + w;
        for dd in select x::date from generate_series(d0::timestamp, d1::timestamp, interval '1 day') x loop
          day0 := (dd + time '04:00') at time zone p.tz;
          select d.due into v from pill_doses d where d.hole_id = p.hole_id and d.slot = p.slot and d.med = m->>'key' and d.due >= day0 and d.due < day0 + interval '1 day' limit 1;
          if v is null then
            tgt := (dd + (m->>'target')::time) at time zone p.tz;
            if tgt < day0 then tgt := tgt + interval '1 day'; end if;
            v := tgt;
            if r = 'clear' then
              select max(a) into prv from unnest(cat) a where a <= tgt;
              select min(u) into nxt from unnest(cdue) u where u > tgt;
              lo := prv + gap; hi := nxt - gap;
              if lo is not null and hi is not null and lo > hi then v := prv + (nxt - prv) / 2;
              else
                if lo is not null and v < lo then v := lo; end if;
                if hi is not null and v > hi then v := hi; end if;
              end if;
            else
              select min(u) into nxt from unnest(cdue) u where u >= day0 + interval '1 hour';
              if nxt is not null and nxt - gap < v then v := nxt - gap; end if;
              if v < day0 + interval '1 hour' then v := day0 + interval '1 hour'; end if;
            end if;
            v := to_timestamp(round(extract(epoch from v) / 300) * 300);
          end if;
          if v >= p_from and v < p_to and v + w > p.starts_at and (m->>'until' is null or dd <= (m->>'until')::date) then
            hole_id := p.hole_id; slot := p.slot; med := m->>'key'; name := m->>'name'; note := m->>'note'; color := m->>'color';
            due := v; opens := v - w; closes := v + w; tz := p.tz;
            return next;
          end if;
          v := null;
        end loop;
      end if;
    end loop;
  end loop;
end $$;
revoke execute on function private.pill_slots(timestamptz, timestamptz) from public, anon, authenticated;

-- checks a plan's meds and keeps only what's known; raises bad_meds / bad_time
create or replace function private.pill_clean(p_meds jsonb) returns jsonb
language plpgsql immutable as $$
declare v jsonb := '[]'; e jsonb; t jsonb; r text; n int := 0; o jsonb; hm text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
begin
  if jsonb_typeof(p_meds) <> 'array' or jsonb_array_length(p_meds) > 10 then raise exception 'bad_meds'; end if;
  for e in select * from jsonb_array_elements(p_meds) loop
    n := n + 1;
    r := coalesce(nullif(e->>'rule', ''), 'times');
    if char_length(coalesce(e->>'name', '')) not between 1 and 40 or char_length(coalesce(e->>'note', '')) > 80 then raise exception 'bad_meds'; end if;
    o := jsonb_build_object('key', left(coalesce(nullif(e->>'key', ''), 'm' || n), 40), 'name', e->>'name', 'note', nullif(e->>'note', ''), 'rule', r,
      'color', case when coalesce(e->>'color', '') ~ '^#[0-9A-Fa-f]{6}$' then e->>'color' else '#F6E27A' end);
    if r = 'times' then
      if jsonb_typeof(e->'times') <> 'array' or jsonb_array_length(e->'times') not between 1 and 8 then raise exception 'bad_meds'; end if;
      for t in select * from jsonb_array_elements(e->'times') loop
        if jsonb_typeof(t) <> 'string' or (t #>> '{}') !~ hm then raise exception 'bad_time'; end if;
      end loop;
      o := o || jsonb_build_object('times', e->'times');
    elsif r = 'every' then
      if coalesce(e->>'every_h', '') !~ '^\d{1,2}$' or (e->>'every_h')::int not between 1 and 48 or coalesce(e->>'first', '') !~ hm
         or char_length(coalesce(e->>'group', '')) not between 1 and 20 then raise exception 'bad_meds'; end if;
      o := o || jsonb_build_object('every_h', (e->>'every_h')::int, 'first', e->>'first', 'group', e->>'group');
    elsif r in ('clear', 'before') then
      if coalesce(e->>'target', '') !~ hm or char_length(coalesce(e->>'of', '')) not between 1 and 20
         or coalesce(e->>'gap_h', '2') !~ '^\d(\.\d+)?$' then raise exception 'bad_meds'; end if;
      o := o || jsonb_build_object('target', e->>'target', 'of', e->>'of', 'gap_h', coalesce((e->>'gap_h')::numeric, 2));
    else raise exception 'bad_meds';
    end if;
    if e->>'until' ~ '^\d{4}-\d{2}-\d{2}$' then o := o || jsonb_build_object('until', e->>'until'); end if;
    v := v || jsonb_build_array(o);
  end loop;
  return v;
end $$;

-- set up (or change, or clear with []) the pad for you or for your partner, from the app; the meds
-- never live in the repo. p_tz = the phone's zone (the taker's phone corrects it on open).
create or replace function public.wh_pill_plan(p_slot smallint, p_meds jsonb, p_tz text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; v_meds jsonb;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  if p_slot not in (0, 1) then raise exception 'bad_slot'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_tz'; end if;
  v_meds := private.pill_clean(p_meds);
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

-- for .github/workflows/pills.yml: plans kept in the private vault repo, [{who: name regex, tz, meds}].
-- Each `who` must match exactly one member of a paired pocket. Returns how many plans it set.
create or replace function private.pill_plans_load(p jsonb) returns int
language plpgsql set search_path = public as $$
declare e jsonb; n int := 0; c int; mm members;
begin
  for e in select * from jsonb_array_elements(p) loop
    select count(*) into c from members v where v.name ~* (e->>'who') and exists (select 1 from members o where o.hole_id = v.hole_id and o.slot <> v.slot);
    if c <> 1 then raise exception 'expected one member for a plan, found %', c; end if;
    select v.* into mm from members v where v.name ~* (e->>'who') and exists (select 1 from members o where o.hole_id = v.hole_id and o.slot <> v.slot);
    insert into pill_plans (hole_id, slot, meds, tz) values (mm.hole_id, mm.slot, private.pill_clean(e->'meds'), coalesce(e->>'tz', 'America/Argentina/Buenos_Aires'))
    on conflict (hole_id, slot) do update set meds = excluded.meds;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function private.pill_plans_load(jsonb) from public, anon, authenticated;
