-- Dec 22 (Manu): "I took it at…" on the pill pad.
-- "I took it at…": move a taken dose to the time it was really taken (HH:MM in the plan's zone, the one
-- nearest its due, no later than now, within 6 hours of due). Meds in the same 'every' group move together,
-- so the next dose of the group is counted from the right time. On time is worked out again.
create or replace function public.wh_pill_retime(p_med text, p_due timestamptz, p_time text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m members; p pill_plans; g text; ks text[]; v_at timestamptz; w interval;
begin
  select * into m from members where user_id = auth.uid();
  if not found then raise exception 'no_hole'; end if;
  select * into p from pill_plans where hole_id = m.hole_id and slot = m.slot;
  if not found or not exists (select 1 from pill_doses d where d.hole_id = m.hole_id and d.slot = m.slot and d.med = p_med and d.due = p_due) then
    raise exception 'no_such_dose';
  end if;
  if coalesce(p_time, '') !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'bad_time'; end if;
  select x.c into v_at from (
    select ((((p_due at time zone p.tz)::date + k) + p_time::time) at time zone p.tz) as c from generate_series(-1, 1) k
  ) x
  where x.c <= now() + interval '1 minute' and x.c between p_due - interval '6 hours' and p_due + interval '6 hours'
  order by abs(extract(epoch from x.c - p_due)) limit 1;
  if v_at is null then raise exception 'bad_time'; end if;
  select e->>'group' into g from jsonb_array_elements(p.meds) e where e->>'key' = p_med and e->>'rule' = 'every';
  ks := case when g is null then array[p_med] else array(select e->>'key' from jsonb_array_elements(p.meds) e where e->>'group' = g) end;
  w := make_interval(mins => p.window_min);
  update pill_doses d set taken_at = v_at, on_time = v_at between d.due - w and d.due + w
   where d.hole_id = m.hole_id and d.slot = m.slot and d.due = p_due and d.med = any(ks);
  return private.pill_pad(m.hole_id, m.slot);
end $$;
revoke execute on function public.wh_pill_retime(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.wh_pill_retime(text, timestamptz, text) to authenticated;
