-- Dec 22 (Manu asked): the 8-hour pair popped at 9:26 am Buenos Aires was really taken at 4:00 am.
-- Moves those doses back to 4:00 (07:00 UTC) and re-marks on time against their window, so the next pair
-- lands at noon. Only doses of 'every' meds popped between 9:20 and 9:32 am that day; fails the deploy
-- unless 1 or 2 doses change.
do $$
declare n int;
begin
  update public.pill_doses d
     set taken_at = timestamptz '2026-12-22 07:00:00+00',
         on_time = timestamptz '2026-12-22 07:00:00+00' between d.due - make_interval(mins => p.window_min) and d.due + make_interval(mins => p.window_min)
    from public.pill_plans p
   where p.hole_id = d.hole_id and p.slot = d.slot
     and d.taken_at >= timestamptz '2026-12-22 12:20:00+00' and d.taken_at < timestamptz '2026-12-22 12:32:00+00'
     and d.med in (select e->>'key' from jsonb_array_elements(p.meds) e where e->>'rule' = 'every');
  get diagnostics n = row_count;
  if n not between 1 and 2 then raise exception 'expected to move 1 or 2 doses, would move %', n; end if;
end $$;
